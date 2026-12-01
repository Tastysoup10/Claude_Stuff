"""Pretends to be the DSi so the server can be tested without the real console.

Usage:  .venv\\Scripts\\python.exe test_client.py [host] [port] [choice]
Saves the last received frame as test-frame.jpg. Sends no button presses.
"""
import socket
import sys

host = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"
port = int(sys.argv[2]) if len(sys.argv) > 2 else 8080
choice = int(sys.argv[3]) if len(sys.argv) > 3 else 0

sock = socket.create_connection((host, port), timeout=15)
reader = sock.makefile("rb")
sock.sendall(f"GET / HTTP/1.1\r\nHost: {host}\r\n\r\n".encode())
while (line := reader.readline()) not in (b"\r\n", b""):
    print("header:", line.decode().strip())
count = int(reader.readline())
print(f"{count} choices:")
for i in range(count):
    print(f"  {i}: {reader.readline().decode().strip()}")

sock.sendall(f"play {choice}\n".encode())
import time
buffer = b""
started = time.perf_counter()
for n in range(60):
    sock.sendall(b"0,0,0\n")
    while True:
        start = buffer.find(b"\xff\xd8")
        end = buffer.find(b"\xff\xd9", start + 2) if start >= 0 else -1
        if end >= 0:
            break
        buffer += sock.recv(65536)
    frame = buffer[start:end + 2]
    buffer = buffer[end + 2:]
    if n % 20 == 0:
        print(f"frame {n}: {len(frame)} bytes")
with open("test-frame.jpg", "wb") as f:
    f.write(frame)
sock.close()
print(f"{60 / (time.perf_counter() - started):.1f} frames per second over 60 frames")
print("saved test-frame.jpg")
