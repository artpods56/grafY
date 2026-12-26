from grafy_core.contracts.code_execution import PythonExecution
from grafy_core.plugins import Plugin

CODE = Plugin(slug="code", title="Code")
CODE.register_service_contract(PythonExecution)
