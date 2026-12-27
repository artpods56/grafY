from grafy_workbench.code import docker_environment, python_execute
from grafy_workbench.code.declaration import CODE as DECLARED

CODE = DECLARED.with_operators(docker_environment, python_execute)
