"""Public name shown for a current member in HTTP and realtime responses."""


def bounded_display_name(display_name: str | None, email: str | None) -> str:
    candidate = (display_name or "").strip()
    if candidate == "":
        email = email or ""
        local, separator, _domain = email.partition("@")
        candidate = local if separator else email
    candidate = candidate.strip() or "collaborator"
    return candidate[:160]
