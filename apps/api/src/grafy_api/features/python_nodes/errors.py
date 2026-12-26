from collections.abc import Mapping
from dataclasses import asdict
from typing import override

from grafy_core.code.python_ast import PythonDiagnostic
from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError


class InvalidPythonCode(GrafyCoreError):
    failure_spec = FailureSpec(
        code="python.invalid_python_code",
        kind=FailureKind.VALIDATION,
        public_message="The Python signature could not be applied.",
    )

    def __init__(self, diagnostics: tuple[PythonDiagnostic, ...]):
        super().__init__("Invalid Python code")
        self.diagnostics = diagnostics

    @property
    @override
    def extensions(self) -> Mapping[str, object]:
        return {"diagnostics": [asdict(item) for item in self.diagnostics]}


def invalid(code: str, message: str) -> InvalidPythonCode:
    return InvalidPythonCode((PythonDiagnostic(code, message),))
