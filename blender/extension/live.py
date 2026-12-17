"""Own a packaged live process and consume its stdout without waiting for I/O."""
import json
import os
import subprocess


class Watch:
    def __init__(self, target, solver, prepare=None):
        self.target = target
        self.prepare = prepare
        self.pending = bytearray()
        self.candidate = None
        self.process = subprocess.Popen([solver, '--follow', target], stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, bufsize=0)
        os.set_blocking(self.process.stdout.fileno(), False)
        os.set_blocking(self.process.stdin.fileno(), False)

    def poll(self):
        if self.process.stdout.closed:
            return None
        latest = None
        budget = 1024 * 1024
        while budget:
            try:
                chunk = os.read(self.process.stdout.fileno(), budget)
            except BlockingIOError:
                break
            if not chunk:
                self.close()
                return 'Disconnected', None
            budget -= len(chunk)
            *lines, tail = chunk.split(b'\n')
            for line in lines:
                self.pending.extend(line)
                status, result = json.loads(self.pending)
                self.pending.clear()
                if status == 'Candidate':
                    self.candidate = self.prepare(result) if self.prepare else result
                    # Only one candidate can be outstanding; this short ACK cannot fill the pipe.
                    try:
                        self.process.stdin.write(b'ready\n')
                    except BrokenPipeError:
                        self.close()
                        return 'Disconnected', None
                else:
                    latest = status, self.candidate if status == 'Live' else None
            self.pending.extend(tail)
        return latest

    def close(self):
        # The packaged worker solves in-process: SIGKILL also cancels a CPU-bound solve.
        self.process.kill()
        self.process.wait()
        self.process.stdout.close()
        self.process.stdin.close()
        self.pending.clear()
        self.candidate = None
