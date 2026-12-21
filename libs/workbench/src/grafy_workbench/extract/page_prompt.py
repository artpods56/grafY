"""Small prompt language for ordered pages. Inserted OCR and JSON stay literal."""

import json
import re

from grafy_core.artifacts import JsonObject
from grafy_core.nodes import MAX_NODE_ERROR_MESSAGE_LENGTH, UserFacingNodeError

_DEFAULT = """Extract the attached page according to the answer format.
<IMAGE_FILENAME>{{ filename }}</IMAGE_FILENAME>
{% if volume %}<VOLUME_NUMBER>{{ volume }}</VOLUME_NUMBER>
{% endif %}{% if context %}<PREVIOUS_PAGE_CONTEXT>{{ context }}</PREVIOUS_PAGE_CONTEXT>
{% endif %}{% if prev_text %}<PREVIOUS_PAGE_TEXT>{{ prev_text }}</PREVIOUS_PAGE_TEXT>
{% endif %}{% if text %}<CURRENT_PAGE_TEXT>{{ text }}</CURRENT_PAGE_TEXT>
{% endif %}{% if next_text %}<NEXT_PAGE_TEXT>{{ next_text }}</NEXT_PAGE_TEXT>
{% endif %}Use neighboring pages only to interpret the current scan."""

_TAG = re.compile(
    r"{{\s*([A-Za-z_]\w*)\s*}}|{%\s*(?:if\s+([A-Za-z_]\w*)|(else|endif))\s*%}"
)


def page_prompt(
    template: str,
    *,
    filename: str,
    index: int,
    volume: int | None,
    previous: JsonObject | None,
    text: str | None,
    next_text: str | None,
    prev_text: str | None,
    retry_error: str | None,
) -> str:
    context = (
        json.dumps(previous, ensure_ascii=False, indent=2)
        if previous is not None
        else None
    )
    values: dict[str, str | int | None] = {
        "filename": filename,
        "CURRENT_PAGE__FILENAME": filename,
        "volume": volume,
        "VOLUME_NUMBER": volume,
        "context": context,
        "PREVIOUS_PAGE__CONTEXT": context,
        "text": text,
        "CURRENT_PAGE__TEXT": text,
        "next_text": next_text,
        "NEXT_PAGE__TEXT": next_text,
        "prev_text": prev_text,
        "PREVIOUS_PAGE__TEXT": prev_text,
        "retry_error": retry_error,
        "RETRY_ERROR": retry_error,
        "index": index,
        "CURRENT_PAGE__PREDICTIONS": None,
    }
    template = template if template.strip() else _DEFAULT
    # Match Jinja's default newline handling only on the template.
    template = template.replace("\r\n", "\n").replace("\r", "\n").removesuffix("\n")
    stack: list[tuple[bool, bool]] = []
    active = True
    parts: list[str] = []
    offset = 0
    included_error = False
    for start in re.finditer(r"{{|{%", template):
        tag = _TAG.match(template, start.start())
        if tag is None:
            raise UserFacingNodeError(
                f"Invalid template tag at character {start.start() + 1}."
            )
        if active:
            parts.append(template[offset : start.start()])
        offset = tag.end()
        name, condition, control = tag.groups()
        variable = name or condition
        if variable and variable not in values:
            raise UserFacingNodeError(
                f"Unknown page prompt variable {variable!r}."[
                    :MAX_NODE_ERROR_MESSAGE_LENGTH
                ]
            )
        if name:
            if active and values[name] is not None:
                parts.append(str(values[name]))
                included_error |= name in {"retry_error", "RETRY_ERROR"}
        elif condition:
            stack.append((active, False))
            active = active and bool(values[condition])
        elif not stack:
            raise UserFacingNodeError(f"Unexpected {control} without an if.")
        elif control == "else":
            parent, had_else = stack[-1]
            if had_else:
                raise UserFacingNodeError("Only one else is allowed per if.")
            stack[-1] = (parent, True)
            active = parent and not active
        else:
            active, _ = stack.pop()
    if stack:
        raise UserFacingNodeError("Missing endif in template.")
    parts.append(template[offset:])
    if retry_error and not included_error:
        parts.append(f"\n\n<RETRY_ERROR>{retry_error}</RETRY_ERROR>")
    return "".join(parts)
