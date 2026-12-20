"""Complete SQL schema bootstrap with feature-owned table declarations."""

from grafy_persistence.column_types import (
    ArtifactOutputsType as ArtifactOutputsType,
)
from grafy_persistence.column_types import (
    GraphDocumentType as GraphDocumentType,
)
from grafy_persistence.column_types import (
    ProjectDocumentType as ProjectDocumentType,
)
from grafy_persistence.column_types import (
    UTCDateTime as UTCDateTime,
)

from grafy_persistence.schema.agent_conversations import (
    agent_conversation_events as agent_conversation_events,
)
from grafy_persistence.schema.agent_conversations import (
    agent_conversations as agent_conversations,
)
from grafy_persistence.schema.agent_keys import (
    agent_keys as agent_keys,
)
from grafy_persistence.schema.agent_turns import (
    agent_turns as agent_turns,
)
from grafy_persistence.schema.artifacts import (
    artifact_objects as artifact_objects,
)
from grafy_persistence.schema.uploads import uploads as uploads
from grafy_persistence.schema.feedback import feedback_reports as feedback_reports
from grafy_persistence.schema.workspace_packs import workspace_packs as workspace_packs
from grafy_persistence.schema.base import NAMING_CONVENTION as NAMING_CONVENTION
from grafy_persistence.schema.base import metadata as metadata
from grafy_persistence.schema.identity import (
    SecurityAuditActorKindType as SecurityAuditActorKindType,
)
from grafy_persistence.schema.identity import (
    SecurityAuditOutcomeType as SecurityAuditOutcomeType,
)
from grafy_persistence.schema.identity import (
    WorkspaceCapabilityTupleType as WorkspaceCapabilityTupleType,
)
from grafy_persistence.schema.identity import (
    WorkspaceInvitationStatusType as WorkspaceInvitationStatusType,
)
from grafy_persistence.schema.identity import (
    WorkspaceKindType as WorkspaceKindType,
)
from grafy_persistence.schema.identity import (
    WorkspaceRoleType as WorkspaceRoleType,
)
from grafy_persistence.schema.identity import (
    auth_sessions as auth_sessions,
)
from grafy_persistence.schema.identity import (
    oidc_identities as oidc_identities,
)
from grafy_persistence.schema.identity import (
    oidc_login_transactions as oidc_login_transactions,
)
from grafy_persistence.schema.identity import (
    personal_access_tokens as personal_access_tokens,
)
from grafy_persistence.schema.identity import (
    security_audit_events as security_audit_events,
)
from grafy_persistence.schema.identity import (
    users as users,
)
from grafy_persistence.schema.identity import (
    workspace_invitations as workspace_invitations,
)
from grafy_persistence.schema.identity import (
    workspace_memberships as workspace_memberships,
)
from grafy_persistence.schema.identity import (
    workspaces as workspaces,
)
from grafy_persistence.schema.library import (
    library_artifact_placements as library_artifact_placements,
)
from grafy_persistence.schema.library import (
    library_folders as library_folders,
)
from grafy_persistence.schema.output_checks import (
    output_checks as output_checks,
)
from grafy_persistence.schema.provider_operations import (
    provider_operations as provider_operations,
)
from grafy_persistence.schema.projects import (
    project_checkpoint_mappings as project_checkpoint_mappings,
)
from grafy_persistence.schema.projects import (
    project_checkpoints as project_checkpoints,
)
from grafy_persistence.schema.projects import (
    project_command_receipts as project_command_receipts,
)
from grafy_persistence.schema.projects import (
    project_folders as project_folders,
)
from grafy_persistence.schema.projects import (
    project_heads as project_heads,
)
from grafy_persistence.schema.projects import (
    project_organizations as project_organizations,
)
from grafy_persistence.schema.projects import (
    projects as projects,
)
from grafy_persistence.schema.projects import (
    user_project_states as user_project_states,
)
from grafy_persistence.schema.runs import (
    instance_pointers as instance_pointers,
)
from grafy_persistence.schema.runs import (
    instance_result_history as instance_result_history,
)
from grafy_persistence.schema.runs import (
    map_item_results as map_item_results,
)
from grafy_persistence.schema.runs import (
    node_results as node_results,
)
from grafy_persistence.schema.runs import (
    project_runs as project_runs,
)
from grafy_persistence.schema.credentials import (
    credentials as credentials,
    node_shared_credential_bindings as node_shared_credential_bindings,
)
