# RNDS-Stream Windows server

A Windows version of the RNDS-Stream PC server. It works with the **unmodified**
`RNDS-Stream.nds` from https://github.com/gavff64/RNDS-Stream. It uses the same
network protocol, port (8080), picture size (205x154), JPEG quality and button
layout as the original Linux server.

## Run
Double-click `start-server.bat`. On the DSi, open RNDS-Stream and pick:
- `Screen N: ...` to stream a whole monitor, or
- `Win: ...` to stream one window (it's brought to the front so keys go to it).

The SD card's `rnds-stream.txt` must contain the address the server prints.

## Controls (same as the original)
| DSi | PC |
|---|---|
| D-pad | W A S D |
| A / B / X / Y | Space / Left Shift / E / Left Ctrl |
| Start / Select | Esc / Tab |
| L / R | Left / right mouse click |
| Drag on touch screen | Move the mouse |

## Differences from the original Linux server
- Captures Windows screens/windows instead of X11 windows; no Steam/Prism scan.
- Keeps running after the DSi disconnects (no restart needed to switch).
- Releases all keys/buttons when the DSi disconnects.
- Draws the mouse pointer onto the picture.
- Uses fast GPU screen capture (DXGI via `dxcam`), falling back to `mss` if that fails.
- Smoother downscaling (box average + Lanczos) and JPEG quality 70 instead of 50.

## Tuning (top of `server.py`)
- `QUALITY`: 50–85. Higher means fewer blocky artifacts, but bigger frames that are slower over Wi-Fi.
- `SUBSAMPLING`: 2 is fast; 0 gives sharper colours but makes the DSi decode slower.
- `MAX_FPS`: the capture rate cap.

## Limits
- Simulated input doesn't reach programs running as administrator, or games with anti-cheat.
- Window mode captures that area of the screen, so anything on top of the window shows too.

## Files
- `server.py`: the server
- `test_client.py`: pretends to be a DSi, for testing: `.venv\Scripts\python.exe test_client.py 10.0.0.13 8080 0`
- `start-server.bat`: starts the server
- `.venv\`: private Python environment (recreate with `py -3.14 -m venv .venv` and `.venv\Scripts\python.exe -m pip install -r requirements.txt`)
