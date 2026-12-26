import subprocess
import sys

from tests.system_env import unix_only

ASK = """
import resource
from plural.relay.open_files import allow_many_sockets
hard = resource.getrlimit(resource.RLIMIT_NOFILE)[1]
resource.setrlimit(resource.RLIMIT_NOFILE, (256, hard))
allow_many_sockets(1000)
print(resource.getrlimit(resource.RLIMIT_NOFILE)[0])
allow_many_sockets(500)
print(resource.getrlimit(resource.RLIMIT_NOFILE)[0])
"""


@unix_only
def test_the_relay_may_hold_more_sockets_than_it_was_started_with() -> None:
    said = subprocess.run([sys.executable, "-c", ASK], capture_output=True, text=True, check=True)
    # Raised to what was asked for, and never lowered.
    assert said.stdout.split() == ["1000", "1000"]
