"""Published result keys for the transition from cff90f823 (ADR 0020).

The catalog always reports the actual source digest. At the fingerprint
boundary only, retain the previous result key for these reviewed builds.
Function nodes now track their own module instead of the Core adapter.
The Mistral transport moved to Core and retries connection failures, without
changing the provider contract or the result of a successful invocation.

Each key covers operator id, version, source closure, dependencies and epoch.
A change to any input falls through automatically. Remove an entry when its
build retires. Never extend this by operator name or wildcard.
"""

from typing import Final

_PUBLISHED_RESULTS: Final[dict[str, str]] = {
    # gis.map.compose@1
    "426d9bbf36291bdc66f38b03a87da4581754ccbd9443d04809296e286345498f": "27576b94e7f18a90ccf97520af690d19f5e2a0038331ea84d36dfaf874095879",
    # gis.map.raster_layer@1
    "47ed56cc6ce1bdc7ad9b5d387f637b65825966868f6f6cf6a690ae8438c65dc0": "75a06345c2a6dbe9050bd260a75e211ebb2ef62a88411613191301415d384280",
    # gis.map.raster_mosaic@1
    "283c8d507f3fb983818564d3e7e8c3a0a087ffe574bff66c825444bfe2f3a1ab": "5915346fb3f4e24a6b184a512fc306c89b3db86b0e94b1fc3ae969ecc65ae6af",
    # gis.map.vector_layer@1
    "1a78eeb09cc4793fb14992a3fe64aaf0c9d76619f29363a206c285c4be2e37d9": "20c24bbe11604cba8442b179e7e870d0849260ca5a72ab6c88712c1c75f01560",
    # gis.map.wms_layer@1
    "5a1020abd2bb32eba283f55afb950c85dd482e076fcca7a0685b7fa97bf16baa": "0f262d2f58e177f1ade5ce191cccefd55dc52c7cf15afd669f911e763cc48b97",
    # mistral.ocr.provider@1
    "55e8a84c6b4c0d0c752e316540542f795843510c62060fa1eeaf3143ae1189f0": "9104d58fd8ac452a95f0c1ec41036e9f9208e35c204d14f2b501d122c039556e",
    # sequence.apply_corrections@1
    "fc77d4825f186dc9127af61f86e20ce37c2ab4fcd0ceb1e5db29350e4b93ceec": "f2cdb6119ae7c7f201b544d2c8ecf1a6668533ad342fa96f65c52847c5ac44d4",
    # sequence.collect@1
    "8b1e37d45579905f15cc5d035fbe1447633b944c5585f031ec173db638b04355": "1f70386fd6a93c366d7b1ea6a6c0acdfca866c8b34f39d764cc23b43ae9c1b3c",
    # sequence.count@1
    "99657e660c3de1d8b6e71843534e12114f7ba19dc48bd5f19d373c9aa0c3b9d6": "6ef39d317eb5723a9d8750134021a04024cc925ba984f064f76bed6b0f59ec77",
    # sequence.item_at@1
    "af6b25f4f1ba176219d3c54ccc66b48940217f0581dce04f83f7e0b842e69b4f": "170967c1f9ba5fc7fba4483dd372384832dc13a86546e5e1aa6e6d18aa7fddb9",
    # sequence.slice@1
    "98ed4f5c872123d6ad7aec6a85870878b513b50a505fb68270de404a084cd23a": "6e31e650c1e3872fa6291aff0827bd3ac1fd6938156f8751cfb60909a398aff7",
    # text.input@1
    "4c20564222652b94b96cc8d0b00053cc00452885aef50d9dfb2c49fd89af9c2e": "95ec7d10242ef97b3593a966ca921edf7efd6088a8398d15b7500d4f08e01ef1",
    # value.apply_correction@1
    "42eca3a9af06bf8626fad1498b695fd66960b70aa04f03610b65f084f62c8507": "103283ddca35bbc381b8adc9f7cae4f6b081b7e316e0602b626a01f4eaa18f29",
    # value.integer@1
    "307eaca09fadd6fde06d24acb4440dec46eb45deb1db97cdea2e56127417c0b7": "e1af66fdce3a51091d0003a7c1a97ad848fc214c92eb2ff122eef039e167e7d8",
}


def result_implementation_digest(source_digest: str) -> str:
    """Preserve existing downstream fingerprints only for an exact match."""
    return _PUBLISHED_RESULTS.get(source_digest, source_digest)
