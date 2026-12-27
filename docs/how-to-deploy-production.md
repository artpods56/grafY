# Deploy Grafy from GitHub

This guide deploys one reviewed `main` commit to a single Linux host. The
default path uses pre-built container images and needs no Git checkout or host
build. When the registry has no image for that commit, the same script builds
from a local checkout. The API image contains the installed application
families. The tiler renders TIFF previews on demand.

PostgreSQL runs inside the Grafy Compose project and stores its data in a
dedicated Docker volume. The database has no host port.

The first SQLite-to-PostgreSQL cutover starts with an empty database. Archive
the old SQLite volume unless the owner explicitly approved a complete data
reset. The current PostgreSQL role owns one dedicated database and has bootstrap
privileges inside the private Grafy container network.

```mermaid
flowchart LR
	PR["Pull request"] --> CI["Required CI"]
	CI --> SHA["Approved main SHA"]
	SHA --> Images["CI publishes images tagged with the SHA"]
	Images --> Pull["Host pulls the SHA's images"]
	Pull --> DB["Back up and migrate PostgreSQL"]
	DB --> Ready["Check /api/ready"]
```

## Release images

The `publish-images` job in `.github/workflows/ci.yml` runs only for pushes to
`main`, and only after every other CI job passes. It builds `linux/amd64`
images and pushes them to GitHub Container Registry, tagged with the full
40-character commit SHA:

| Image | Source | Used by |
| --- | --- | --- |
| `ghcr.io/artpods56/grafy-api` | `api.Dockerfile`, `api-release` target | `migrate`, `api` |
| `ghcr.io/artpods56/grafy-web` | `web.Dockerfile` | `web` |
| `ghcr.io/artpods56/grafy-gateway` | `gateway.Dockerfile` (nginx config baked in) | `gateway` |
| `ghcr.io/artpods56/grafy-tiler` | `tiler.Dockerfile`, `tiler` target | `tiler` |

The gateway image bakes in `infra/docker/gateway/nginx.conf`. If a request
already has `X-Forwarded-Proto`, the gateway keeps it, so a TLS terminator in
front of the loopback listener uses the published image. Do not bind-mount a
host copy of `nginx.conf`. When the header is absent, the gateway reports its
own scheme. The `/storage/` route allows only `PUT` to the artifact bucket and
waits up to 600 seconds between reads of the request body.

Set `GRAFY_STAGED_UPLOAD_MAX_BYTES` once for both `api` and `gateway` (default
64 MiB, maximum 2 GiB). Recreate both services after changing it. At startup
the gateway sets the storage limit to that exact byte count and allows 1 MiB
extra for other requests. Raise the body limit at any TLS reverse proxy in
front of the gateway too. For example, for 512 MiB set
`GRAFY_STAGED_UPLOAD_MAX_BYTES=536870912` and use `client_max_body_size 515m;`
at the front nginx proxy.

Because images are pushed only after green CI on `main`, a SHA that has images
is an approved commit.

The first publish creates each package as private. Either make the four
packages public in the GitHub package settings, or run `docker login ghcr.io`
on the host with a token that has `read:packages`.

## Prepare the host

Install Docker Engine, the Docker Compose plugin, and `curl`. No repository
clone is needed. Create the deployment directory and download the example
environment file for the commit you are deploying:

```bash
sudo install -d -m 700 -o "$USER" /opt/graphy/.deployment
curl --fail --location \
	--output /opt/graphy/.deployment/grafy.env \
	https://raw.githubusercontent.com/artpods56/grafY/<40-character-commit-sha>/infra/docker/.env.production.example
chmod 600 /opt/graphy/.deployment/grafy.env
```

Download the deployment script once, from a commit you trust, and keep it on the
host:

```bash
curl --fail --location --output /opt/graphy/deploy-production.sh \
	https://raw.githubusercontent.com/artpods56/grafY/<40-character-commit-sha>/scripts/deploy-production.sh
chmod 700 /opt/graphy/deploy-production.sh
```

Set the existing OIDC, public-origin, encryption, HMAC, and storage values in
`/opt/graphy/.deployment/grafy.env`. To put every `@ihpan.edu.pl`
login in one shared Workspace, add:

```dotenv
GRAFY_OIDC_DOMAIN_WORKSPACES=ihpan.edu.pl:ihpan:IHPAN
```

To let an account disable and re-enable other users through
`POST /api/v1/admin/users/{id}/disable` and `/enable`, list the email your OIDC
provider sends for it (`email_verified` is not required):

```dotenv
GRAFY_OPERATOR_EMAILS=you@example.org
```

To configure Tool packs, mount a TOML file read-only in the API service
using the site Compose override and set `GRAFY_CATALOG_CONFIG` to its path
inside the container. The API validates the file on startup.

```toml
[defaults]
workspace_packs = ["essentials", "document_ocr"]

[packs]
evaluation = false

[operators]
"ocr.filter_tiff_jev" = false
```

Defaults apply when a Workspace is created. The deployment switches apply
to discovery in every Workspace. Essentials is always available and subscribed.

Add these PostgreSQL values:

```dotenv
GRAFY_POSTGRES_DB=grafy
GRAFY_POSTGRES_USER=grafy
GRAFY_POSTGRES_PASSWORD=<64 lowercase hexadecimal characters>
GRAFY_POSTGRES_VOLUME=grafy-postgres
GRAFY_POSTGRES_IMAGE=postgres@sha256:<approved-image-digest>
```

Generate the password with `openssl rand -hex 32`. Keep it hexadecimal because
the Compose override uses the same value as both a PostgreSQL password and a
URL password.

The PostgreSQL override constructs the database URL and supplies it to
`migrate` and `api`. Pin `GRAFY_POSTGRES_IMAGE` to the digest that
you approved for the release. If the variable is absent, Compose uses the
current `postgres:17-alpine` image. A `GRAFY_DOCKER_DATABASE_URL` value affects
the base Compose file only; the PostgreSQL override ignores it.

To keep S3 or other site-specific Compose settings, put them in a separate
root-owned file. Set `GRAFY_STORAGE_COMPOSE_OVERRIDE` to its absolute path when
you run the deployment script.

## Enable Python execution in Compose

Python execution defaults to off. Access to the Docker socket gives the API
control of the host Docker daemon, effectively root access on a standard
Docker installation. Enable it only on a host where the API can have that
privilege. The Python containers receive only the individual read-only input
mounts and run offline.

Create a private staging directory on the daemon host with
`install -d -m 700 /var/lib/grafy/python-runs`. Add these mounts to the
site override selected by `GRAFY_STORAGE_COMPOSE_OVERRIDE`.

```yaml
services:
  api:
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /var/lib/grafy/python-runs:/run/grafy-python
```

Set the matching paths in the Compose environment file.

```dotenv
GRAFY_CODE_EXECUTION_ENABLED=true
GRAFY_CODE_EXECUTION_STAGING_DIR=/run/grafy-python
GRAFY_CODE_EXECUTION_STAGING_HOST_DIR=/var/lib/grafy/python-runs
```

The API writes into the first path. The daemon must see the same files at
the second path. Both paths must be absolute and free of commas. Before
enabling execution in pull mode, install `grafy-python-data-science:local`
on the daemon host or configure a locally available image through
`GRAFY_CODE_EXECUTION_ENVIRONMENTS`. The runner never pulls images.
To disable execution, remove the three settings and both mounts, then
recreate the API service.

## Keep sign-in working through DNS and IdP outages

The API caches OIDC discovery metadata and signing keys for five minutes, then
refreshes them. Two variables in `grafy.env` extend how long the last validated
copies keep serving while the identity provider is unreachable:

```dotenv
GRAFY_OIDC_DISCOVERY_STALE_IF_ERROR_SECONDS=86400
GRAFY_OIDC_JWKS_STALE_IF_ERROR_SECONDS=3600
```

The discovery document rarely changes, so it serves stale for 24 hours by
default; signing keys rotate, so they serve stale for 1 hour. Set either to `0`
to fail closed as soon as the five-minute freshness expires. A refresh that
succeeds but fails validation (issuer mismatch, missing endpoints) never falls
back to stale data.

These caches do not cover the token exchange: the login callback still calls
the IdP's token endpoint over the network, so a total DNS outage breaks sign-in
at that step regardless of the cache windows. The host resolver configuration
below is what keeps the token exchange working through an upstream failure.

- **Use two independent upstream resolvers.** Not two IPs of the same resolver,
  and not behind the same tunnel or firewall. They must fail independently.
- **Serve stale DNS on the host.** On Ubuntu 24.04, set `StaleRetentionSec=`
  in `/etc/systemd/resolved.conf` (for example `StaleRetentionSec=86400`) and
  restart `systemd-resolved`. The host keeps answering from the last known
  records when upstreams stop responding. Docker's embedded DNS forwards to
  the host resolver, so containers benefit too.
- **Probe OIDC and DNS from the production host.** A periodic cron or external
  check that resolves the issuer host and fetches
  `/.well-known/openid-configuration` alerts on failure before users report it.
- **Never pin the IdP in `/etc/hosts` permanently.** A pin silently breaks when
  the IdP changes IP. If one is used during an incident, tag it and remove it
  after.

## Perform the first cutover

Record the exact commit that passed CI. Use the 40-character SHA shown by
GitHub, not a branch name.

Stop the old deployment and save its volumes before you delete legacy data. If
the owner explicitly approved a complete reset, record that approval and skip
the legacy backup. The exact backup command depends on the old Compose project
and volume names. Confirm both names with `docker compose ls` and
`docker volume ls`.

Run the deployment script:

```bash
/opt/graphy/deploy-production.sh <40-character-commit-sha>
```

By default the script downloads that commit's `compose.yaml` and
`compose.postgres.yaml` into `/opt/graphy/.deployment/releases/<sha>/`, renders
the merged Compose configuration, and pulls the active services' SHA-tagged
images before stopping API traffic. Plugins run as application code and are
included in the API image. A SHA without published images fails at the pull,
while the previous release is still serving. The script then creates a
PostgreSQL dump and removes the previous one-shot `migrate` container. Compose
runs Alembic once before it starts the API, waits for every long-lived
service, and requests `/api/ready` through the configured loopback gateway
port. A migration failure leaves the gateway stopped.

When `/api/ready` succeeds, the script prunes unused `grafy-*` images locally
and under `GRAFY_IMAGE_REGISTRY` (default `ghcr.io/artpods56`). It keeps the
current and previous SHA tags and local Python runtime tags matching
`grafy-python-*:local`. It leaves other repositories such as `postgres`,
`minio`, `mape2`, and `registry` alone. Images still in use are skipped
without failing the deploy.

To build on the host instead of pulling, pass the checkout that contains the
commit:

```bash
/opt/graphy/deploy-production.sh --build /opt/graphy/src <40-character-commit-sha>
```

`GRAFY_BUILD_REPO_DIR` selects the same checkout when `--build` is omitted.
The script extracts `git archive` of that SHA into a temporary directory,
removes the directory when it exits, and builds `grafy-gateway:<sha>`,
`grafy-api:<sha>` (target `api-release`), `grafy-tiler:<sha>` (target `tiler`),
and `grafy-web:<sha>`. When the archive includes `runtimes/python/Dockerfile`,
the script also builds `grafy-python-data-science:<sha>` and tags it as
`grafy-python-data-science:local` once `/api/ready` succeeds.
Set `GRAFY_BUILD_PYTHON_RUNTIME=false` in the deployment script's environment
to skip that build. `GRAFY_BUILD_DIGEST` is the SHA-256 of that archive, and
the API image receives it as a build argument. Compose files are copied from
the archive. This mode does not fetch them from GitHub and does not pull
registry images. It never drops the database. Resetting production data stays
a manual step outside this script.

On the first cutover, the dump contains the new empty PostgreSQL database. On
later deployments, the dump contains the pre-migration production database.
The script never removes the `grafy-postgres` or `grafy-data` volume.

Check the result through the public TLS endpoint. Sign in and run one small
graph before you remove the archived SQLite volume.

## Deploy another release to ai-ihpan

Choose the release before changing the host:

```bash
git fetch origin
gh run list --branch main --workflow CI --limit 10
gh run view <run-id>
```

For the newest published image, select the newest `main` run whose four
`Publish grafy-* image` jobs succeeded. A newer merge can still be queued or
building. If the request names the newest `main` commit, wait for that commit's
images instead. Record the full SHA and keep the target fixed during deployment.

Inspect the running release and its Compose file paths:

```bash
ssh ai-ihpan 'cat /opt/graphy/.deployment/current-revision'
ssh ai-ihpan 'docker inspect grafy-api-1 --format \
	"{{ index .Config.Labels \"com.docker.compose.project.config_files\" }}"'
```

Use the deployment's existing wrapper. On `ai-ihpan`,
`/opt/graphy/.deployment/current-deployment` identifies the directory containing
`deploy.sh`. That wrapper supplies the production environment and combined site
override. Before the ADR 0017 cutover, remove the retired Plugin runtime and
egress-broker services and their runtime environment variables from that
override. Remove the API Docker socket mount unless the site explicitly
[enables Python execution](#enable-python-execution-in-compose).
Keep the storage, network, and secret configuration. Do not replace the environment with an example file.

Run the pinned release and capture the complete output:

> **Single Project canvas cutover (migration `0016`, ADR 0041).** Before
> deploying `0016` onto an existing `0015` database:
>
> 1. Pause any host auto-deploy job (`touch /opt/grafy/state/auto-deploy.disabled`
>    if present) before merging to `main`.
> 2. Run `uv run python scripts/preflight_single_canvas.py --database-url <copy-url>`
>    against a read-only copy of the production PostgreSQL database (the script is
>    read-only and requires the `0015` schema). Confirm zero `unreadable_document`
>    rows and review any `orphaned`/`ambiguous` result pointers or Projects above
>    the 100-view cap.
> 3. Migration `0016` removes legacy `agent_*` tables and refuses `alembic downgrade`
>    when any Project exists. Always rely on the pre-migration `pg_dump` created by
>    `deploy-production.sh` (see *Roll back a failed release* below). After `migrate`
>    succeeds, inspect its logs for any `removed` warnings.
> 4. Open browser tabs running WS protocol v2 stop cleanly with
>    `protocol_incompatible` until refreshed, and exports in format ≤ 3 are rejected
>    after cutover.

```bash
ssh ai-ihpan bash -s <<'REMOTE'
set -euo pipefail
umask 077
revision='<40-character-commit-sha>'
deployment_dir="$(cat /opt/graphy/.deployment/current-deployment)"
operation_dir="/opt/graphy/.deployment/deploy-${revision:0:8}-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 "$operation_dir"
cp /opt/graphy/.deployment/current-revision "$operation_dir/previous-revision"
"$deployment_dir/deploy.sh" "$revision" </dev/null >"$operation_dir/deploy.log" 2>&1
tail -20 "$operation_dir/deploy.log"
REMOTE
```

Keep `</dev/null` on the deployment command. A child Docker command can otherwise
consume the remaining script sent through SSH. Read the saved log after a
failure; do not pipe a running deployment into `head` or another command that
closes its input early.

Every family updates with the API image. Do not run Plugin publication,
promotion, or selection commands. Invocation cache keys include the
operator implementation fingerprint.

Node requests now leave from the API network. Set
`GRAFY_EGRESS_TRUSTED_DESTINATIONS` only for deployment-owned private
services that nodes must reach. Keep deployment egress filtering as a backstop;
the application guard validates and pins graph-configured destinations.

## Add the tiler

The `tiler` service renders TIFF artifacts into tiles and thumbnails on demand
(`docs/design/tiff-on-demand-tiles.md`). It is internal: no host port, no
gateway route, and it takes no URL, only an HMAC grant the API signs. The
release that introduces it fails `compose config` until the two operator inputs
below exist, so prepare them before deploying that SHA.

Nothing here touches the running host until you run it yourself. These steps
create secrets; keep them in the environment file and the MinIO account, never
in a commit, a ticket, or a chat.

**1. Generate the shared signing key** and put it in the environment file next
to the other keys. The API and the tiler read the same value; to rotate,
temporarily list two comma-separated keys on the tiler.

```bash
openssl rand -base64 32   # -> GRAFY_TILER_SHARED_KEY in grafy.env
```

**Manual signing-key rotation.** Keep at most current and previous keys. First
set `TILER_SIGNING_KEYS` on the tiler to `old,new` and recreate only the tiler.
Then set `GRAFY_TILER_SHARED_KEY=new,old` and recreate the API and tiler; the
API signs with the first trimmed key, while the tiler accepts both. After at
least 65 seconds (grant lifetime plus clock skew), set the shared value to
`new` and recreate both. Never print keys in logs. With Compose's common
variable mapping, override the tiler environment for the first stage. Rollback
within the overlap window is the same procedure with the order reversed.

**2. Create a read-only MinIO account.** The tiler reads objects through GDAL
and must not be able to write or list. With an `mc` alias for the operator's
MinIO (`mc alias set minio http://minio:9000 <admin-user> <admin-password>`):

```bash
cat > /tmp/grafy-tiler-read.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::workbench-artifacts/*"]
    }
  ]
}
JSON
mc admin policy create minio grafy-tiler-read /tmp/grafy-tiler-read.json
secret="$(openssl rand -hex 24)"  # a leading "-" is an mc flag
mc admin user add minio grafy-tiler "$secret"
mc admin policy attach minio grafy-tiler-read --user grafy-tiler
rm /tmp/grafy-tiler-read.json
printf 'GRAFY_TILER_S3_SECRET_ACCESS_KEY=%s\n' "$secret"   # copy into grafy.env
unset secret
```

Use the bucket in `GRAFY_STORAGE_BUCKET` if it is not `workbench-artifacts`.
Put the account's access key and secret in the environment file as
`GRAFY_TILER_S3_ACCESS_KEY_ID` and `GRAFY_TILER_S3_SECRET_ACCESS_KEY`. Do not
reuse the API's `GRAFY_S3_*` read-write key. The CI container test creates the
same account with these commands and proves that it can read an object but
cannot write or list.

**3. Attach the tiler to the MinIO network.** Add the `tiler` service to the
site storage override (`/etc/grafy/storage.override.yaml` on `ai-ihpan`), next
to `api` and `gateway`, the same way
`infra/docker/compose.shared-storage.yaml` does:

```yaml
services:
  tiler:
    networks:
      default:
      shared-storage:
```

The tiler reuses `GRAFY_S3_ENDPOINT_URL`, `GRAFY_S3_REGION` and
`GRAFY_S3_FORCE_PATH_STYLE` from the API, so set path-style addressing for
MinIO there (`GRAFY_S3_FORCE_PATH_STYLE=true`).

Enable the API proxy with `GRAFY_TILER_URL=http://tiler:8100`. The API uses
`GRAFY_TILER_SHARED_KEY` to sign reads after checking Workspace access. Unset
`GRAFY_TILER_URL` to disable the proxy without stopping the API.
`GRAFY_TILER_RENDERER_VERSION` defaults to `1` and must match the tiler renderer
version; update it whenever renderer settings change output. The API timeout
is `GRAFY_TILER_TIMEOUT_SECONDS=10` for tiles and thumbnails, and
`GRAFY_TILER_INFO_TIMEOUT_SECONDS=30` for info. Native window reads use
`GRAFY_TILER_WINDOW_TIMEOUT_SECONDS=30`. These are whole-request deadlines; the
API retries only a window read, once, after a timeout or a dropped connection.
Rendering concurrency is bounded in the tiler.

**Sizing and limits.** The defaults suit `ai-ihpan`: 2 CPUs
(`GRAFY_TILER_CPUS`), 1.5 GiB RAM (`GRAFY_TILER_MEMORY`), an image of about
550 MB, and a 2 GiB tile cache on the `grafy-tiler-cache` volume
(`GRAFY_TILER_CACHE_MAX_BYTES`). The cache is derived data, evicted
least-recently-used, and safe to delete. `GRAFY_TILER_WORKERS` stays at 1;
concurrency is a bounded render pool (`GRAFY_TILER_RENDER_CONCURRENCY`, with
`GRAFY_TILER_QUEUE_DEPTH` waiting requests before it answers 503).

**Verify.** `docker compose ... ps tiler` should show `healthy`. The health
check opens `/health`, which also proves the cache volume is writable. The
tiler has no public URL; the API proxy that uses it ships separately.

**Roll back.** A release without a tiler needs nothing special:
`--remove-orphans` in the deploy script stops it. To retire the account,
`mc admin user remove minio grafy-tiler`.

## Verify and record the deployment

Check the host and the public endpoint:

```bash
ssh ai-ihpan 'cat /opt/graphy/.deployment/current-revision'
ssh ai-ihpan 'docker ps --filter name=grafy --format "{{.Names}} {{.Image}} {{.Status}}"'
curl --fail --silent --show-error https://graphs.ihpan.edu.pl/api/ready
curl --fail --silent --show-error --output /dev/null \
	--write-out 'HTTP %{http_code}\n' https://graphs.ihpan.edu.pl/
```

Confirm that API, web, and gateway use the target SHA and report healthy.
Verify catalog readiness in each affected Workspace. Python and SQL nodes must
be absent. Run [View an uploaded TIFF on a map](how-to-run-gis.md) with a small
GeoTIFF and open its artifact before declaring the deployment usable.

Keep the SHA, previous SHA, database dump path, deployment log, and verification
results in the operation directory. Keep database dumps protected. Never include environment contents or bearer
credentials in the report. Health and catalog checks do not prove an
authenticated graph run; record whether you exercised that separately.

## Roll back a failed release

The script records the deployed and previous SHAs in `/opt/graphy/.deployment`.
Database dumps use the timestamp and previous SHA in their filenames.

If the release fails before Alembic changes the database, run the script with
the previous SHA. A pull deploy can roll back only to a SHA that still has
published images. `--build` can roll back to any commit in the local checkout.
If Alembic changed the database, stop Grafy and restore the
matching dump before you start the previous commit. Do not run an older binary
against a newer schema. The schema is one baseline revision and its downgrade drops
every table, so never downgrade a deployed database to roll a release back: restore
the dump taken before the failed migration instead.

Restore a dump only during a maintenance window:

```bash
docker compose \
	--project-name grafy \
	--env-file /opt/graphy/.deployment/grafy.env \
	-f /opt/graphy/.deployment/releases/<sha>/compose.yaml \
	-f /opt/graphy/.deployment/releases/<sha>/compose.postgres.yaml \
	stop gateway api

docker compose \
	--project-name grafy \
	--env-file /opt/graphy/.deployment/grafy.env \
	-f /opt/graphy/.deployment/releases/<sha>/compose.yaml \
	-f /opt/graphy/.deployment/releases/<sha>/compose.postgres.yaml \
	exec -T postgres dropdb --if-exists --username grafy grafy

docker compose \
	--project-name grafy \
	--env-file /opt/graphy/.deployment/grafy.env \
	-f /opt/graphy/.deployment/releases/<sha>/compose.yaml \
	-f /opt/graphy/.deployment/releases/<sha>/compose.postgres.yaml \
	exec -T postgres createdb --username grafy --owner grafy grafy

docker compose \
	--project-name grafy \
	--env-file /opt/graphy/.deployment/grafy.env \
	-f /opt/graphy/.deployment/releases/<sha>/compose.yaml \
	-f /opt/graphy/.deployment/releases/<sha>/compose.postgres.yaml \
	exec -T postgres pg_restore --clean --if-exists --no-owner \
		--username grafy --dbname grafy < /opt/graphy/.deployment/<backup>.dump
```

Run the deployment script with the previous SHA, and set the same
`GRAFY_*_IMAGE` variables the script exports if you restore by hand. Use the
database name and user from `/opt/graphy/.deployment/grafy.env` when they differ
from the defaults above.

## Add a manual GitHub deployment job

The current `.github/workflows/ci.yml` is the release gate. It applies every
Alembic migration to PostgreSQL, runs backend tests, checks Python and web code,
builds the production web application and runs the automated test suites.
The workflow runs for pull requests and pushes to `main`. On `main`, it ends by
publishing the release images.

Keep production deployment separate from CI until the host has a dedicated
self-hosted runner or a narrowly scoped SSH deployment account. Add a
`workflow_dispatch` workflow when that account exists. Configure the job as
follows:

1. Require the GitHub `production` environment and its reviewer approval.
2. Accept a 40-character commit SHA as input.
3. Verify that the SHA's images exist. They exist only for CI-green `main` commits.
4. Send only the SHA to the host-side deployment command.
5. Run `/opt/graphy/deploy-production.sh <sha>` on the host.
6. Record the SHA and health-check result in the GitHub job summary.

Store the SSH key, host key, and connection details in GitHub environment
secrets. Keep `/opt/graphy/.deployment/grafy.env`, the PostgreSQL password,
OIDC client secret, encryption keys, and storage credentials on the host. The
GitHub job does not need those application secrets.

Protect `main`, require the existing CI jobs, and disable force pushes. The
manual job must deploy the approved SHA rather than whichever commit happens to
be at the tip of `main` when the job starts.

The Git commit SHA remains the release identifier for image tags, Compose files,
and rollback.
