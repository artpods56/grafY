"""A service contract is a nominal protocol a node can hand to another node.

The object that satisfies it is built while the consumer runs and is gone when
that computation ends. It is not an artifact: nothing here stores, logs, or
serializes an instance.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from math import isfinite
from types import MappingProxyType
from typing import Any, cast

from pydantic import JsonValue
from pydantic_core import CoreSchema, core_schema

_MARKER = "__service_contract__"


@dataclass(frozen=True, slots=True)
class ServiceContractKey:
    """The id and version of one service contract, without its title or protocol."""

    id: str
    version: int

    def __post_init__(self) -> None:
        if self.id.strip() == "" or self.id != self.id.strip() or " " in self.id:
            raise ValueError("Service contract id must be non-empty without whitespace")
        if len(self.id) > 255:
            raise ValueError("Service contract id must be at most 255 characters")
        if isinstance(self.version, bool) or self.version < 1:
            raise ValueError("Service contract version must be a positive integer")


@dataclass(frozen=True, slots=True)
class ServiceContract:
    """One version of a service contract, owned by the plugin that defines it."""

    id: str
    version: int
    title: str
    protocol: type[object]

    @property
    def key(self) -> ServiceContractKey:
        return ServiceContractKey(self.id, self.version)


@dataclass(frozen=True, slots=True)
class BoundServiceProvider:
    """Catalog metadata for the provider connected to one service input."""

    title: str
    contract: ServiceContractKey
    features: frozenset[str]


def service_contract(
    contract_id: str,
    *,
    version: int,
    title: str,
) -> Callable[[type[Any]], type[Any]]:
    """Record ``contract_id``, ``version`` and ``title`` on a protocol class.

    A class implements the contract only when the protocol is in its nominal
    method resolution order. A method of the same name is not an implementation.
    """

    key = ServiceContractKey(contract_id, version)
    normalized_title = title.strip()
    if normalized_title == "" or title != normalized_title:
        raise ValueError(
            "Service contract title must be non-empty without surrounding whitespace"
        )
    if len(normalized_title) > 255:
        raise ValueError("Service contract title must be at most 255 characters")

    def decorate[ProtocolT: type[Any]](protocol: ProtocolT) -> ProtocolT:
        if _MARKER in protocol.__dict__:
            raise ValueError(f"{protocol.__name__} already declares a service contract")
        spec = ServiceContract(
            id=key.id,
            version=key.version,
            title=normalized_title,
            protocol=protocol,
        )
        setattr(protocol, _MARKER, spec)
        _install_nominal_schema(protocol)
        return protocol

    return decorate


def marked_contract(cls: type[object]) -> ServiceContract | None:
    """The contract declared on ``cls`` itself, ignoring contracts it inherits."""

    raw = cls.__dict__.get(_MARKER)
    if isinstance(raw, ServiceContract):
        return raw
    return None


def produced_contracts(cls: type[object]) -> tuple[ServiceContract, ...]:
    """Every contract in ``cls``'s nominal method resolution order, once each."""

    found: list[ServiceContract] = []
    seen: set[ServiceContractKey] = set()
    for base in cls.__mro__:
        spec = marked_contract(base)
        if spec is None or spec.key in seen:
            continue
        seen.add(spec.key)
        found.append(spec)
    return tuple(found)


def implements_service_contract(value: object, contract: type[object]) -> bool:
    """Whether ``value`` is a nominal instance of ``contract``.

    Membership is identity in the instance's method resolution order. A class
    that only defines a method of the same name does not implement the contract.
    """

    return any(base is contract for base in type(value).__mro__)


def _install_nominal_schema(protocol: type[object]) -> None:
    """Let a node model accept nominal instances of this protocol.

    Pydantic would otherwise treat the protocol structurally, or refuse to
    validate it at all. The source type of the annotation is what must appear
    in the value's method resolution order, so a field typed as the protocol
    accepts its subclasses and a field typed as a subclass accepts that subclass.
    """

    def get_schema(
        cls: type[object],
        source: type[object],
        handler: object,
    ) -> CoreSchema:
        del cls, handler

        def validate(value: object) -> object:
            if implements_service_contract(value, source):
                return value
            raise ValueError(f"Expected an instance of {source.__qualname__}")

        return core_schema.no_info_plain_validator_function(validate)

    setattr(protocol, "__get_pydantic_core_schema__", classmethod(get_schema))


type FrozenJson = (
    None | bool | int | float | str | tuple[FrozenJson, ...] | Mapping[str, FrozenJson]
)


def _freeze_json(value: object, ancestors: set[int]) -> FrozenJson:
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if not isfinite(value):
            raise ValueError("Cache options must contain finite JSON values")
        return value
    value_id = id(value)
    if isinstance(value, (Mapping, list, tuple)):
        if value_id in ancestors:
            raise ValueError("Cache options must not contain cycles")
        ancestors.add(value_id)
        try:
            if isinstance(value, Mapping):
                result: dict[str, FrozenJson] = {}
                for key, item in cast(Mapping[object, object], value).items():
                    if not isinstance(key, str):
                        raise ValueError("Cache option keys must be strings")
                    result[key] = _freeze_json(item, ancestors)
                return MappingProxyType(result)
            return tuple(
                _freeze_json(item, ancestors) for item in cast(Sequence[object], value)
            )
        finally:
            ancestors.remove(value_id)
    raise ValueError("Cache options must contain JSON values")


def _thaw_json(value: FrozenJson) -> JsonValue:
    if isinstance(value, Mapping):
        return {key: _thaw_json(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [_thaw_json(item) for item in value]
    return value


@dataclass(frozen=True, slots=True)
class ServiceCacheIdentity:
    """Cache identity for one configured provider instance.

    A None revision identifies a moving alias and must bypass ProviderCache.
    See docs/design/provider-operation-cache.md.
    """

    deployment: str
    revision: str | None
    options: Mapping[str, object] = field(default_factory=lambda: dict[str, object]())

    def __post_init__(self) -> None:
        for name, value in (
            ("deployment", self.deployment),
            ("revision", self.revision),
        ):
            if value is None and name == "revision":
                continue
            if (
                not isinstance(value, str)
                or not value
                or value != value.strip()
                or len(value) > 255
            ):
                raise ValueError(f"Invalid cache identity {name}")
        frozen = _freeze_json(self.options, set())
        if not isinstance(frozen, Mapping):
            raise ValueError("Cache options must be a mapping")
        object.__setattr__(self, "options", frozen)

    def options_payload(self) -> dict[str, JsonValue]:
        """Return a fresh JSON-compatible copy of the provider options."""
        return {
            key: _thaw_json(cast(FrozenJson, value))
            for key, value in self.options.items()
        }


__all__ = [
    "BoundServiceProvider",
    "FrozenJson",
    "ServiceCacheIdentity",
    "ServiceContract",
    "ServiceContractKey",
    "implements_service_contract",
    "marked_contract",
    "produced_contracts",
    "service_contract",
]
