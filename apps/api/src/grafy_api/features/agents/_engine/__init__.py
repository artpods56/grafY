"""The background half of Agent turns, private to the agents feature.

The workflows beside this package decide whether a send is admitted, which turn a Stop
means and what a restart left behind. This package is what keeps running after they have
returned: the live turns of this process, the task each one streams in, the transaction
that writes each ending, and the bounded queue the room is told through.
"""
