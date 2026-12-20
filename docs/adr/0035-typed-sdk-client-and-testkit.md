# 0035. The Python SDK is the REST test client

Accepted

MCP and external consumers already await grafY operations. Keep one asynchronous
HTTPX client per actor. The same client can talk to an HTTPS server, an ASGI app
or a fake transport. Its context manager owns the HTTP session. The fixture that
started the ASGI app owns the app's lifespan.

`GrafyClient` composes resource workflows such as `client.projects` for MCP
and scripts. `client.endpoints` exposes one operation per published HTTP route.
Each operation validates the wire payload and returns an `ApiResponse[T]` with
typed data and the original HTTP response. Use an explicit Workspace argument
where the route requires one. The server remains responsible for authorization.

The checked and raw paths share the API origin, cookie jar, request headers and
bearer middleware. Checked calls classify failures and redact credentials.
`client.raw` exposes HTTP failures unchanged for negative tests. Never replay a
failed write automatically. Send a signed storage request separately without
the API's cookies or bearer token.

Generate wire models, endpoint methods and blocking test bindings from the
published OpenAPI document. Importing server schemas would let a server change
silently change its own test oracle. Architecture tests check source isolation,
operation coverage, field names, required properties and generated file drift.
Keep independent examples for protocol details that OpenAPI cannot express,
including streamed bytes, redirects and omitted fields versus explicit null.

In API tests use `grafy_testkit.api.sdk.asgi_client` for an isolated async
actor. For synchronous tests use `builtin_sdk` or `TestSDK(browser)`. The blocking
adapter calls the same async operations on the browser's lifespan portal and
shares its cookie jar with WebSocket setup. Keep frame-level assertions on the
browser. Check the original response when the precise JSON shape, omitted
fields, a redirect or a binary payload is itself the contract.
