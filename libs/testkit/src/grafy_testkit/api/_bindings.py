# Generated from the async SDK by scripts/generate_sdk.py.
from grafy_client._endpoints.resources import Resources
from grafy_testkit.api._portal import Portal


class AdminCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.disable_user = portal.bind(resources.admin.disable_user)
        self.enable_user = portal.bind(resources.admin.enable_user)
        self.get_operator_status = portal.bind(resources.admin.get_operator_status)
        self.get_user = portal.bind(resources.admin.get_user)


class AgentsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.cancel_agent_turn = portal.bind(resources.agents.cancel_agent_turn)
        self.clear_agent_key = portal.bind(resources.agents.clear_agent_key)
        self.fork_agent_conversation = portal.bind(
            resources.agents.fork_agent_conversation
        )
        self.get_active_agent_turn = portal.bind(resources.agents.get_active_agent_turn)
        self.get_agent_conversation = portal.bind(
            resources.agents.get_agent_conversation
        )
        self.get_agent_model = portal.bind(resources.agents.get_agent_model)
        self.list_agent_conversation_events = portal.bind(
            resources.agents.list_agent_conversation_events
        )
        self.list_agent_conversations = portal.bind(
            resources.agents.list_agent_conversations
        )
        self.send_agent_turn = portal.bind(resources.agents.send_agent_turn)
        self.set_agent_key = portal.bind(resources.agents.set_agent_key)
        self.start_agent_conversation = portal.bind(
            resources.agents.start_agent_conversation
        )


class ArtifactsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.artifact_thumbnail = portal.bind(resources.artifacts.artifact_thumbnail)
        self.create_artifact = portal.bind(resources.artifacts.create_artifact)
        self.create_table_text_artifacts = portal.bind(
            resources.artifacts.create_table_text_artifacts
        )
        self.diff_table = portal.bind(resources.artifacts.diff_table)
        self.diff_tiff_regions = portal.bind(resources.artifacts.diff_tiff_regions)
        self.get_artifact_content = portal.bind(
            resources.artifacts.get_artifact_content
        )
        self.get_artifact_download = portal.bind(
            resources.artifacts.get_artifact_download
        )
        self.get_geo_exact_feature = portal.bind(
            resources.artifacts.get_geo_exact_feature
        )
        self.get_geo_features_geojson = portal.bind(
            resources.artifacts.get_geo_features_geojson
        )
        self.get_geo_raster_tile = portal.bind(resources.artifacts.get_geo_raster_tile)
        self.get_geo_raster_tilejson = portal.bind(
            resources.artifacts.get_geo_raster_tilejson
        )
        self.get_geo_render_descriptor = portal.bind(
            resources.artifacts.get_geo_render_descriptor
        )
        self.get_gpkg_layers = portal.bind(resources.artifacts.get_gpkg_layers)
        self.get_related_artifact_lineage = portal.bind(
            resources.artifacts.get_related_artifact_lineage
        )
        self.get_table_artifact_cell = portal.bind(
            resources.artifacts.get_table_artifact_cell
        )
        self.get_table_artifact_page = portal.bind(
            resources.artifacts.get_table_artifact_page
        )
        self.get_table_artifact_schema = portal.bind(
            resources.artifacts.get_table_artifact_schema
        )
        self.image_info = portal.bind(resources.artifacts.image_info)
        self.image_thumbnail = portal.bind(resources.artifacts.image_thumbnail)
        self.image_tile = portal.bind(resources.artifacts.image_tile)
        self.inspect_tiff_regions = portal.bind(
            resources.artifacts.inspect_tiff_regions
        )
        self.patch_geo_features = portal.bind(resources.artifacts.patch_geo_features)
        self.patch_table = portal.bind(resources.artifacts.patch_table)
        self.patch_tiff_regions = portal.bind(resources.artifacts.patch_tiff_regions)
        self.pdf_info = portal.bind(resources.artifacts.pdf_info)
        self.pdf_page = portal.bind(resources.artifacts.pdf_page)
        self.query_geo_features = portal.bind(resources.artifacts.query_geo_features)
        self.query_table_artifact_page = portal.bind(
            resources.artifacts.query_table_artifact_page
        )
        self.render_geo_artifacts = portal.bind(
            resources.artifacts.render_geo_artifacts
        )
        self.resolve_artifact_lineage = portal.bind(
            resources.artifacts.resolve_artifact_lineage
        )
        self.source_info = portal.bind(resources.artifacts.source_info)
        self.source_region = portal.bind(resources.artifacts.source_region)
        self.source_view = portal.bind(resources.artifacts.source_view)


class AuthCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.delete_session = portal.bind(resources.auth.delete_session)
        self.get_session = portal.bind(resources.auth.get_session)
        self.list_sessions = portal.bind(resources.auth.list_sessions)
        self.oidc_callback = portal.bind(resources.auth.oidc_callback)
        self.oidc_login = portal.bind(resources.auth.oidc_login)
        self.revoke_session = portal.bind(resources.auth.revoke_session)


class CatalogCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.list_node_field_options = portal.bind(
            resources.catalog.list_node_field_options
        )
        self.list_nodes = portal.bind(resources.catalog.list_nodes)
        self.list_packs = portal.bind(resources.catalog.list_packs)
        self.set_pack_subscription = portal.bind(
            resources.catalog.set_pack_subscription
        )


class CredentialsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.create_shared_credential = portal.bind(
            resources.credentials.create_shared_credential
        )
        self.delete_shared_credential = portal.bind(
            resources.credentials.delete_shared_credential
        )
        self.list_candidate_credential_field_options = portal.bind(
            resources.credentials.list_candidate_credential_field_options
        )
        self.list_saved_credential_field_options = portal.bind(
            resources.credentials.list_saved_credential_field_options
        )
        self.list_shared_credentials = portal.bind(
            resources.credentials.list_shared_credentials
        )
        self.update_shared_credential = portal.bind(
            resources.credentials.update_shared_credential
        )
        self.verify_saved_shared_credential = portal.bind(
            resources.credentials.verify_saved_shared_credential
        )
        self.verify_shared_candidate = portal.bind(
            resources.credentials.verify_shared_candidate
        )


class FeedbackCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.delete_feedback_report = portal.bind(
            resources.feedback.delete_feedback_report
        )
        self.get_feedback_report = portal.bind(resources.feedback.get_feedback_report)
        self.get_feedback_screenshot = portal.bind(
            resources.feedback.get_feedback_screenshot
        )
        self.list_feedback_reports = portal.bind(
            resources.feedback.list_feedback_reports
        )
        self.send_feedback_report_to_github = portal.bind(
            resources.feedback.send_feedback_report_to_github
        )
        self.submit_feedback = portal.bind(resources.feedback.submit_feedback)
        self.update_feedback_report = portal.bind(
            resources.feedback.update_feedback_report
        )


class LibraryCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.create_library_folder = portal.bind(
            resources.library.create_library_folder
        )
        self.delete_library_artifact = portal.bind(
            resources.library.delete_library_artifact
        )
        self.delete_library_folder = portal.bind(
            resources.library.delete_library_folder
        )
        self.list_library_artifacts = portal.bind(
            resources.library.list_library_artifacts
        )
        self.list_library_folders = portal.bind(resources.library.list_library_folders)
        self.move_library_artifacts = portal.bind(
            resources.library.move_library_artifacts
        )
        self.move_library_folder = portal.bind(resources.library.move_library_folder)
        self.rename_library_artifact = portal.bind(
            resources.library.rename_library_artifact
        )
        self.rename_library_folder = portal.bind(
            resources.library.rename_library_folder
        )
        self.save_library_artifact_from_artifact = portal.bind(
            resources.library.save_library_artifact_from_artifact
        )
        self.save_library_artifact_from_instance = portal.bind(
            resources.library.save_library_artifact_from_instance
        )
        self.save_library_artifact_from_upload = portal.bind(
            resources.library.save_library_artifact_from_upload
        )


class NodeSecretsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.get_node_secret_status = portal.bind(
            resources.node_secrets.get_node_secret_status
        )
        self.set_shared_binding = portal.bind(resources.node_secrets.set_shared_binding)
        self.verify_node_secret = portal.bind(resources.node_secrets.verify_node_secret)


class ProjectsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.archive_project = portal.bind(resources.projects.archive_project)
        self.assign_project_folder = portal.bind(
            resources.projects.assign_project_folder
        )
        self.checkpoint_project = portal.bind(resources.projects.checkpoint_project)
        self.copy_exact_head = portal.bind(resources.projects.copy_exact_head)
        self.create_project = portal.bind(resources.projects.create_project)
        self.create_project_folder = portal.bind(
            resources.projects.create_project_folder
        )
        self.delete_project = portal.bind(resources.projects.delete_project)
        self.delete_project_folder = portal.bind(
            resources.projects.delete_project_folder
        )
        self.export_project = portal.bind(resources.projects.export_project)
        self.get_project = portal.bind(resources.projects.get_project)
        self.get_project_checkpoint = portal.bind(
            resources.projects.get_project_checkpoint
        )
        self.get_project_head = portal.bind(resources.projects.get_project_head)
        self.import_project = portal.bind(resources.projects.import_project)
        self.list_accessible_projects = portal.bind(
            resources.projects.list_accessible_projects
        )
        self.list_output_checks = portal.bind(resources.projects.list_output_checks)
        self.list_project_checkpoints = portal.bind(
            resources.projects.list_project_checkpoints
        )
        self.list_project_folders = portal.bind(resources.projects.list_project_folders)
        self.list_project_trash = portal.bind(resources.projects.list_project_trash)
        self.list_projects = portal.bind(resources.projects.list_projects)
        self.put_output_checks = portal.bind(resources.projects.put_output_checks)
        self.record_project_open = portal.bind(resources.projects.record_project_open)
        self.rename_project_folder = portal.bind(
            resources.projects.rename_project_folder
        )
        self.restore_project = portal.bind(resources.projects.restore_project)
        self.restore_project_checkpoint = portal.bind(
            resources.projects.restore_project_checkpoint
        )
        self.restore_project_from_trash = portal.bind(
            resources.projects.restore_project_from_trash
        )
        self.star_project = portal.bind(resources.projects.star_project)
        self.submit_project_commands = portal.bind(
            resources.projects.submit_project_commands
        )
        self.unstar_project = portal.bind(resources.projects.unstar_project)


class RendersCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.render_canvas = portal.bind(resources.renders.render_canvas)
        self.render_pane = portal.bind(resources.renders.render_pane)
        self.render_view = portal.bind(resources.renders.render_view)


class ReviewsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.handback_review_decision = portal.bind(
            resources.reviews.handback_review_decision
        )
        self.list_review_decisions = portal.bind(
            resources.reviews.list_review_decisions
        )
        self.propose_review_decisions = portal.bind(
            resources.reviews.propose_review_decisions
        )
        self.submit_review_decisions = portal.bind(
            resources.reviews.submit_review_decisions
        )


class RunsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.call_graph_tool = portal.bind(resources.runs.call_graph_tool)
        self.call_node_tool = portal.bind(resources.runs.call_node_tool)
        self.cancel_run = portal.bind(resources.runs.cancel_run)
        self.get_instance_history = portal.bind(resources.runs.get_instance_history)
        self.get_instance_result = portal.bind(resources.runs.get_instance_result)
        self.get_instance_results = portal.bind(resources.runs.get_instance_results)
        self.get_run = portal.bind(resources.runs.get_run)
        self.list_graph_instances = portal.bind(resources.runs.list_graph_instances)
        self.list_runs = portal.bind(resources.runs.list_runs)
        self.start_run = portal.bind(resources.runs.start_run)
        self.stream_node_preview = portal.bind(resources.runs.stream_node_preview)


class UploadsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.complete_upload = portal.bind(resources.uploads.complete_upload)
        self.create_upload = portal.bind(resources.uploads.create_upload)
        self.receive_upload_content = portal.bind(
            resources.uploads.receive_upload_content
        )


class ViewSessionsCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.close_view_session = portal.bind(
            resources.view_sessions.close_view_session
        )
        self.get_view_session = portal.bind(resources.view_sessions.get_view_session)
        self.open_view_session = portal.bind(resources.view_sessions.open_view_session)
        self.update_view_session = portal.bind(
            resources.view_sessions.update_view_session
        )


class WorkspacesCalls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.accept_workspace_invitation = portal.bind(
            resources.workspaces.accept_workspace_invitation
        )
        self.cancel_workspace_invitation = portal.bind(
            resources.workspaces.cancel_workspace_invitation
        )
        self.change_member_role = portal.bind(resources.workspaces.change_member_role)
        self.create_personal_access_token = portal.bind(
            resources.workspaces.create_personal_access_token
        )
        self.create_workspace = portal.bind(resources.workspaces.create_workspace)
        self.create_workspace_invitation = portal.bind(
            resources.workspaces.create_workspace_invitation
        )
        self.decline_workspace_invitation = portal.bind(
            resources.workspaces.decline_workspace_invitation
        )
        self.list_members = portal.bind(resources.workspaces.list_members)
        self.list_my_workspace_invitations = portal.bind(
            resources.workspaces.list_my_workspace_invitations
        )
        self.list_personal_access_tokens = portal.bind(
            resources.workspaces.list_personal_access_tokens
        )
        self.list_workspace_invitations = portal.bind(
            resources.workspaces.list_workspace_invitations
        )
        self.list_workspaces = portal.bind(resources.workspaces.list_workspaces)
        self.remove_member = portal.bind(resources.workspaces.remove_member)
        self.resolve_invitation_candidate = portal.bind(
            resources.workspaces.resolve_invitation_candidate
        )
        self.revoke_personal_access_token = portal.bind(
            resources.workspaces.revoke_personal_access_token
        )


class Calls:
    def __init__(self, resources: Resources, portal: Portal) -> None:
        self.admin = AdminCalls(resources, portal)
        self.agents = AgentsCalls(resources, portal)
        self.artifacts = ArtifactsCalls(resources, portal)
        self.auth = AuthCalls(resources, portal)
        self.catalog = CatalogCalls(resources, portal)
        self.credentials = CredentialsCalls(resources, portal)
        self.feedback = FeedbackCalls(resources, portal)
        self.library = LibraryCalls(resources, portal)
        self.node_secrets = NodeSecretsCalls(resources, portal)
        self.projects = ProjectsCalls(resources, portal)
        self.renders = RendersCalls(resources, portal)
        self.reviews = ReviewsCalls(resources, portal)
        self.runs = RunsCalls(resources, portal)
        self.uploads = UploadsCalls(resources, portal)
        self.view_sessions = ViewSessionsCalls(resources, portal)
        self.workspaces = WorkspacesCalls(resources, portal)
