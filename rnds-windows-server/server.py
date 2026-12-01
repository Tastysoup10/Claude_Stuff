"""
RNDS-Stream Windows server.

Streams your Windows screen (or one window) to the unmodified RNDS-Stream.nds
on a Nintendo DSi, and turns DSi buttons/touch into keyboard and mouse input.

It speaks exactly the same protocol as the original Linux server
(server/dsi_stream_server.rb in gavff64/RNDS-Stream):

  1. DSi sends an HTTP GET request (we read it and ignore it).
  2. We reply with HTTP headers, then "<count>\n" and one "<source>: <name>\n"
     line per choice.
  3. DSi sends "play <index>\n".
  4. Loop: DSi sends "<held_buttons>,<touch_dx>,<touch_dy>\n", we reply with
     one JPEG frame.

Run:  .venv\\Scripts\\python.exe server.py      (or double-click start-server.bat)
"""

import argparse
import ctypes
import io
import socket
import sys
import threading
import time
from ctypes import wintypes

import mss
from PIL import Image, ImageDraw

MSS = getattr(mss, "MSS", None) or mss.mss  # newer mss renamed mss.mss to mss.MSS

try:  # fast GPU screen capture (DXGI Desktop Duplication); falls back to mss if unavailable
    import dxcam
except ImportError:
    dxcam = None

# ----------------------------------------------------------------- settings --
PORT = 8080             # the DSi program always connects to port 8080
WIDTH, HEIGHT = 205, 154  # same as the original server; the DSi stretches this to its top screen
QUALITY = 70            # JPEG quality (original: 50). Higher = cleaner but bigger/slower frames
SUBSAMPLING = 2         # JPEG colour detail: 2 = 4:2:0 (fast to decode), 0 = 4:4:4 (sharper colour, ~2x decode work)
MAX_FPS = 30            # capture rate cap, same as the original server
MOUSE_SPEED = 2         # touch-drag multiplier, same as the original server
CLIENT_TIMEOUT = 10     # seconds without a frame request before we assume the DSi is gone

# DSi button bits -> keyboard scan codes. Same layout as the original server.
CONTROLS = {
    1 << 6: (0x11, "W"),           # Up
    1 << 7: (0x1F, "S"),           # Down
    1 << 5: (0x1E, "A"),           # Left
    1 << 4: (0x20, "D"),           # Right
    1 << 0: (0x39, "Space"),       # A
    1 << 1: (0x2A, "Left Shift"),  # B
    1 << 10: (0x12, "E"),          # X
    1 << 11: (0x1D, "Left Ctrl"),  # Y
    1 << 3: (0x01, "Esc"),         # Start
    1 << 2: (0x0F, "Tab"),         # Select
}

# DSi L / R -> mouse buttons (down flag, up flag). Same as the original server.
MOUSE_LEFTDOWN, MOUSE_LEFTUP = 0x0002, 0x0004
MOUSE_RIGHTDOWN, MOUSE_RIGHTUP = 0x0008, 0x0010
MOUSE_MOVE = 0x0001
MOUSE = {
    1 << 9: (MOUSE_LEFTDOWN, MOUSE_LEFTUP),    # L
    1 << 8: (MOUSE_RIGHTDOWN, MOUSE_RIGHTUP),  # R
}

# ------------------------------------------------------------ Windows APIs --
user32 = ctypes.WinDLL("user32", use_last_error=True)
dwmapi = ctypes.WinDLL("dwmapi")

# Use real pixel coordinates even when Windows display scaling is above 100%.
try:
    user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))  # PER_MONITOR_AWARE_V2
except (AttributeError, OSError):
    pass

ULONG_PTR = ctypes.c_size_t


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ("u",)
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]


INPUT_MOUSE, INPUT_KEYBOARD = 0, 1
KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE = 0x0002, 0x0008

WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
for _name in ("IsWindowVisible", "IsIconic", "IsWindow", "GetWindowTextLengthW", "SetForegroundWindow"):
    getattr(user32, _name).argtypes = [wintypes.HWND]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
user32.GetWindow.restype = wintypes.HWND
user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
dwmapi.DwmGetWindowAttribute.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]

GW_OWNER = 4
GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
DWMWA_EXTENDED_FRAME_BOUNDS = 9
DWMWA_CLOAKED = 14
SW_RESTORE = 9


def send_inputs(items):
    if items:
        arr = (INPUT * len(items))(*items)
        user32.SendInput(len(items), arr, ctypes.sizeof(INPUT))


def key_event(scan, down):
    event = INPUT(type=INPUT_KEYBOARD)
    event.ki = KEYBDINPUT(0, scan, KEYEVENTF_SCANCODE | (0 if down else KEYEVENTF_KEYUP), 0, 0)
    return event


def mouse_event(flags, dx=0, dy=0):
    event = INPUT(type=INPUT_MOUSE)
    event.mi = MOUSEINPUT(dx, dy, 0, flags, 0, 0)
    return event


def clean_label(text, limit=60):
    """The DSi console shows plain ASCII only; replace anything else with '?'."""
    text = "".join(ch if 32 <= ord(ch) < 127 else "?" for ch in text)
    return text[:limit]


# ----------------------------------------------------------------- targets --
class ScreenTarget:
    def __init__(self, number, monitor):
        self.monitor = monitor
        self.label = f"Screen {number}: {monitor['width']}x{monitor['height']}"

    def region(self):
        return dict(self.monitor)

    def activate(self):
        pass


class WindowTarget:
    def __init__(self, hwnd, title):
        self.hwnd = hwnd
        self.title = title
        self.label = f"Win: {clean_label(title)}"

    def region(self):
        if not user32.IsWindow(self.hwnd) or user32.IsIconic(self.hwnd):
            return None
        rect = wintypes.RECT()
        if dwmapi.DwmGetWindowAttribute(self.hwnd, DWMWA_EXTENDED_FRAME_BOUNDS,
                                        ctypes.byref(rect), ctypes.sizeof(rect)) != 0:
            return None
        return {"left": rect.left, "top": rect.top,
                "width": rect.right - rect.left, "height": rect.bottom - rect.top}

    def activate(self):
        """Bring the window to the front so key presses go to it."""
        if user32.IsIconic(self.hwnd):
            user32.ShowWindow(self.hwnd, SW_RESTORE)
        # Windows only lets a background program focus another window right after
        # a key press, so tap Alt first (a common, harmless workaround).
        send_inputs([key_event(0x38, True), key_event(0x38, False)])
        user32.SetForegroundWindow(self.hwnd)


def list_windows():
    windows = []

    @WNDENUMPROC
    def callback(hwnd, _):
        if not user32.IsWindowVisible(hwnd) or user32.GetWindow(hwnd, GW_OWNER):
            return True
        if user32.GetWindowLongW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW:
            return True
        cloaked = wintypes.DWORD()
        dwmapi.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, ctypes.byref(cloaked), ctypes.sizeof(cloaked))
        if cloaked.value:  # hidden "ghost" windows such as suspended Store apps
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length == 0:
            return True
        buffer = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buffer, length + 1)
        title = buffer.value.strip()
        if title and title != "Program Manager":
            windows.append(WindowTarget(hwnd, title))
        return True

    user32.EnumWindows(callback, 0)
    return windows


def build_targets():
    with MSS() as sct:
        screens = [ScreenTarget(i, m) for i, m in enumerate(sct.monitors[1:], start=1)]
    return screens + list_windows()


# ----------------------------------------------------------------- capture --
_cameras = {}  # one fast-capture object per screen, reused between connections


def get_camera(output_index):
    """Fast GPU capture for a screen, or None to use the slower fallback."""
    if dxcam is None:
        return None
    if output_index not in _cameras:
        try:
            _cameras[output_index] = dxcam.create(output_idx=output_index, output_color="BGRA")
            print(f"Using fast capture (DXGI) for screen {output_index + 1}")
        except Exception as error:
            print(f"Fast capture unavailable for screen {output_index + 1} ({error}); using slower capture")
            _cameras[output_index] = None
    return _cameras[output_index]


def monitor_for(monitors, region):
    """Index (1-based, like mss) of the screen containing the middle of the region."""
    cx = region["left"] + region["width"] // 2
    cy = region["top"] + region["height"] // 2
    for index, m in enumerate(monitors[1:], start=1):
        if m["left"] <= cx < m["left"] + m["width"] and m["top"] <= cy < m["top"] + m["height"]:
            return index
    return 1


def clamp(region, monitor):
    """The part of the region that is on the given screen (or None)."""
    left = max(region["left"], monitor["left"])
    top = max(region["top"], monitor["top"])
    right = min(region["left"] + region["width"], monitor["left"] + monitor["width"])
    bottom = min(region["top"] + region["height"], monitor["top"] + monitor["height"])
    if right - left < 2 or bottom - top < 2:
        return None
    return {"left": left, "top": top, "width": right - left, "height": bottom - top}


class Capturer(threading.Thread):
    """Grabs the target continuously and keeps only the newest JPEG (like the original's leaky queue)."""

    def __init__(self, target):
        super().__init__(daemon=True)
        self.target = target
        self.condition = threading.Condition()
        self.frame = None
        self.number = 0
        self.stopped = threading.Event()

    def run(self):
        camera, camera_monitor = None, None
        with MSS() as sct:
            monitors = sct.monitors  # [0] = all screens, [1..] = each screen
            try:
                while not self.stopped.is_set():
                    started = time.perf_counter()
                    region = self.target.region()
                    index = monitor_for(monitors, region) if region else None
                    box = clamp(region, monitors[index]) if index else None
                    if not box:  # window minimised or closed: wait for it
                        time.sleep(0.1)
                        continue

                    if index != camera_monitor:  # (re)start fast capture on the right screen
                        if camera:
                            camera.stop()
                        camera, camera_monitor = get_camera(index - 1), index
                        if camera:
                            camera.start(target_fps=MAX_FPS, video_mode=True)

                    image, bgr = None, False
                    if camera:
                        image = self.grab_fast(camera, monitors[index], box)
                        bgr = image is not None
                    if image is None:  # slow fallback (GDI)
                        shot = sct.grab(box)
                        image = Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")
                        delay = 1 / MAX_FPS - (time.perf_counter() - started)
                        if delay > 0:
                            time.sleep(delay)

                    jpeg = self.encode(image, bgr, box)
                    with self.condition:
                        self.frame = jpeg
                        self.number += 1
                        self.condition.notify_all()
            finally:
                if camera:
                    camera.stop()

    @staticmethod
    def grab_fast(camera, monitor, box):
        """Newest frame from the GPU capture, cropped to the box. Returns a BGRA image (colours not yet swapped)."""
        try:
            frame = camera.get_latest_frame()  # waits for the next frame (paced at MAX_FPS)
        except Exception:
            return None
        if frame is None:
            return None
        height, width = frame.shape[:2]
        full = Image.frombuffer("RGBA", (width, height), frame, "raw", "RGBA", 0, 1)
        left, top = box["left"] - monitor["left"], box["top"] - monitor["top"]
        crop = (max(0, left), max(0, top), min(width, left + box["width"]), min(height, top + box["height"]))
        return full if crop == (0, 0, width, height) else full.crop(crop)

    def encode(self, image, bgr, box):
        # Shrink in two steps: a fast box-average down to ~2x the target, then a sharp
        # Lanczos filter. Much cleaner than one big bilinear jump (less shimmer/jaggies).
        width, height = image.size
        factor = max(1, min(width // (WIDTH * 2), height // (HEIGHT * 2)))
        if factor > 1:
            image = image.reduce(factor)
        image = image.resize((WIDTH, HEIGHT), Image.LANCZOS)
        if bgr:  # GPU capture gives blue-green-red order; swap on the small image (cheap)
            blue, green, red, _ = image.split()
            image = Image.merge("RGB", (red, green, blue))
        self.draw_pointer(image, box)
        out = io.BytesIO()
        image.save(out, "JPEG", quality=QUALITY, subsampling=SUBSAMPLING)
        return out.getvalue()

    @staticmethod
    def draw_pointer(image, box):
        """Screenshots don't include the mouse pointer, so draw a small arrow where it is."""
        point = wintypes.POINT()
        if not user32.GetCursorPos(ctypes.byref(point)):
            return
        if not (box["left"] <= point.x < box["left"] + box["width"]
                and box["top"] <= point.y < box["top"] + box["height"]):
            return
        x = (point.x - box["left"]) * WIDTH / box["width"]
        y = (point.y - box["top"]) * HEIGHT / box["height"]
        arrow = [(x, y), (x, y + 9), (x + 2.5, y + 6.5), (x + 4.5, y + 10.5),
                 (x + 6, y + 9.5), (x + 4, y + 6), (x + 7, y + 6)]
        ImageDraw.Draw(image).polygon(arrow, fill="white", outline="black")

    def wait_for_new(self, last_sent):
        with self.condition:
            self.condition.wait_for(lambda: self.number != last_sent or self.stopped.is_set(), timeout=5)
            return self.frame, self.number

    def stop(self):
        self.stopped.set()
        with self.condition:
            self.condition.notify_all()


# ------------------------------------------------------------------- input --
class InputState:
    def __init__(self):
        self.previous = 0

    def update(self, held, dx, dy):
        events = []
        for bit, (scan, _) in CONTROLS.items():
            was, now = bool(self.previous & bit), bool(held & bit)
            if was != now:
                events.append(key_event(scan, now))
        for bit, (down, up) in MOUSE.items():
            was, now = bool(self.previous & bit), bool(held & bit)
            if was != now:
                events.append(mouse_event(down if now else up))
        if dx or dy:
            events.append(mouse_event(MOUSE_MOVE, dx * MOUSE_SPEED, dy * MOUSE_SPEED))
        send_inputs(events)
        self.previous = held

    def release_all(self):
        """Never leave a key or mouse button stuck down when the DSi disconnects."""
        self.update(0, 0, 0)


# ------------------------------------------------------------------ server --
def handle_client(conn, address):
    print(f"DSi connected from {address[0]}")
    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    reader = conn.makefile("rb")

    conn.settimeout(CLIENT_TIMEOUT)
    while True:  # read and ignore the DSi's HTTP request
        line = reader.readline()
        if not line:
            return
        if line in (b"\r\n", b"\n"):
            break

    targets = build_targets()
    conn.sendall(b"HTTP/1.1 200 OK\r\n"
                 b"Content-Type: application/octet-stream\r\n"
                 b"Connection: close\r\n\r\n")
    listing = f"{len(targets)}\n" + "".join(f"{t.label}\n" for t in targets)
    conn.sendall(listing.encode("ascii", "replace"))
    print(f"Sent {len(targets)} choices; waiting for the DSi to pick one...")

    conn.settimeout(None)  # the player can take as long as they like in the menu
    choice = reader.readline().decode("ascii", "replace").split()
    if len(choice) != 2 or choice[0] != "play" or not choice[1].isdigit() or int(choice[1]) >= len(targets):
        print(f"Unexpected choice from DSi: {choice!r}")
        return
    target = targets[int(choice[1])]
    print(f"Streaming {target.label}  (Ctrl+C to stop the server)")
    target.activate()

    capturer = Capturer(target)
    capturer.start()
    inputs = InputState()
    sent = 0
    frames = 0
    started = time.perf_counter()
    conn.settimeout(CLIENT_TIMEOUT)
    try:
        while True:
            line = reader.readline()  # the DSi asks for each frame, sending held buttons + touch movement
            if not line:
                break
            try:
                held, dx, dy = (int(v) for v in line.decode("ascii").strip().split(","))
            except ValueError:
                continue
            inputs.update(held, dx, dy)
            frame, number = capturer.wait_for_new(sent)
            if frame is None:
                continue
            conn.sendall(frame)
            sent = number
            frames += 1
            if frames % 100 == 0:
                print(f"  {frames} frames sent, {frames / (time.perf_counter() - started):.1f} fps")
    except (socket.timeout, ConnectionError, OSError) as error:
        print(f"Connection ended: {error.__class__.__name__}")
    finally:
        inputs.release_all()
        capturer.stop()
        print("DSi disconnected. Ready for the next connection.\n")


def local_addresses():
    """The PC's address on the home network (the one used to reach the router).
    A UDP 'connect' only picks a route; no data is actually sent."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))  # reserved documentation address, never contacted
        return [probe.getsockname()[0]]
    except OSError:
        return []
    finally:
        probe.close()


def main():
    parser = argparse.ArgumentParser(description="RNDS-Stream Windows server")
    parser.add_argument("--port", type=int, default=PORT, help="port to listen on (the DSi uses 8080)")
    parser.add_argument("--list", action="store_true", help="print what the DSi menu would show, then exit")
    args = parser.parse_args()

    if args.list:
        for i, target in enumerate(build_targets()):
            print(f"{i:2}: {target.label}")
        return

    try:
        server = socket.create_server(("0.0.0.0", args.port))
    except OSError as error:
        print(f"Could not listen on port {args.port}: {error}")
        print("Is another server (for example the WSL one, or a WSL port forward) using it?")
        sys.exit(1)
    server.settimeout(1.0)  # lets Ctrl+C work on Windows

    print(f"RNDS-Stream Windows server listening on port {args.port}")
    for ip in local_addresses():
        print(f"  PC address: {ip}   (this goes in rnds-stream.txt)")
    print("Waiting for the DSi...  (Ctrl+C to stop)\n")

    try:
        while True:
            try:
                conn, address = server.accept()
            except socket.timeout:
                continue
            with conn:
                try:
                    handle_client(conn, address)
                except (ConnectionError, OSError) as error:
                    print(f"Connection problem: {error}\n")
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.close()


if __name__ == "__main__":
    main()
