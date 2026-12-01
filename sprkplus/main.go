// SPRK+ WASD keyboard driver using Gobot.
//
// Usage (pass your robot's Bluetooth name, printed on it, e.g. SK-1234):
//
//	go run . SK-1234
//
// Controls:
//
//	W/A/S/D  hold to roll forward / left / back / right
//	Space    stop
//	1-5      speed (1 = slow, 5 = full)
//	Q / E    rotate left / right 15 degrees (hold to keep turning;
//	         steers while rolling, aims while stopped)
//	[ / ]    lights dimmer / brighter
//	X        quit (Ctrl+C also works)
package main

import (
	"fmt"
	"os"
	"strings"
	"time"

	"gobot.io/x/gobot/v2"
	"gobot.io/x/gobot/v2/drivers/ble/sphero"
	"gobot.io/x/gobot/v2/platforms/bleclient"
	"golang.org/x/term"
)

// A terminal only reports key presses (plus auto-repeat while held), never
// key releases, so the robot stops when no drive key has arrived for this
// long. It must be longer than Windows' key-repeat delay.
const holdTimeout = 700 * time.Millisecond

var speeds = map[byte]uint8{'1': 50, '2': 90, '3': 130, '4': 180, '5': 255}

func main() {
	if len(os.Args) < 2 {
		fmt.Println("usage: go run . <SPRK+ name or BLE address, e.g. SK-1234>")
		os.Exit(1)
	}

	// Give up after 20s instead of Gobot's silent 10-minute default.
	var bleAdaptor *bleclient.Adaptor
	if len(os.Args) > 2 && os.Args[2] == "debug" {
		// print every Bluetooth device seen while searching
		bleAdaptor = bleclient.NewAdaptor(os.Args[1], bleclient.WithScanTimeout(20*time.Second), bleclient.WithDebug())
	} else {
		bleAdaptor = bleclient.NewAdaptor(os.Args[1], bleclient.WithScanTimeout(20*time.Second))
	}
	sprk := sphero.NewSPRKPlusDriver(bleAdaptor)
	robot := gobot.NewRobot("sprkBot",
		[]gobot.Connection{bleAdaptor},
		[]gobot.Device{sprk},
	)

	fmt.Println("Connecting to", os.Args[1], "...")
	if err := robot.Start(false); err != nil {
		fmt.Println("Could not connect:", err)
		if strings.Contains(err.Error(), "scan timeout") {
			fmt.Println(`
Couldn't find the robot advertising as "` + os.Args[1] + `". Try:
  - Remove the SPRK+ in Windows Settings > Bluetooth & devices (Remove device)
  - Close the Sphero app / turn off your phone's Bluetooth
  - Close any other terminal still running this program
  - Wake the robot (charger on/off) and run again right away
  - Run with "debug" at the end to list every device seen, e.g.
      go run . ` + os.Args[1] + ` debug`)
		}
		shutdown(robot, sprk)
		os.Exit(1)
	}

	// Light brightness in percent; change with [ and ] while driving.
	brightness := 20
	setLights := func() {
		level := uint8(brightness * 255 / 100)
		sprk.SetRGB(0, level, 0)         // green body light = ready
		sprk.SetBackLEDBrightness(level) // tail light: "forward" is away from it
	}
	setLights()
	sprk.SetStabilization(true)

	oldState, err := term.MakeRaw(int(os.Stdin.Fd()))
	if err != nil {
		fmt.Println("Could not read the keyboard:", err)
		shutdown(robot, sprk)
		os.Exit(1)
	}

	fmt.Print("\r\nConnected! W/A/S/D = drive (hold)   Space = stop   1-5 = speed\r\n" +
		"Q/E = rotate left/right   [ / ] = lights dimmer/brighter   X = quit\r\n" +
		"Tip: \"forward\" is away from the blue tail light. Use Q/E to aim it.\r\n\r\n")

	keys := make(chan byte)
	go func() {
		buf := make([]byte, 16)
		for {
			n, err := os.Stdin.Read(buf)
			if err != nil {
				close(keys)
				return
			}
			for _, b := range buf[:n] {
				keys <- b
			}
		}
	}()

	speed := speeds['2']
	offset := 0     // heading correction from Q/E rotating
	direction := -1 // current drive heading, -1 = stopped
	lastDrive := time.Time{}
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()

	heading := func(dir int) uint16 { return uint16(((dir+offset)%360 + 360) % 360) }

	status := func(msg string) { fmt.Printf("\r%-60s", msg) }

loop:
	for {
		select {
		case b, ok := <-keys:
			if !ok {
				break loop
			}
			if b >= 'A' && b <= 'Z' {
				b += 'a' - 'A'
			}
			switch b {
			case 'w', 'a', 's', 'd':
				dir := map[byte]int{'w': 0, 'd': 90, 's': 180, 'a': 270}[b]
				lastDrive = time.Now()
				if dir != direction {
					direction = dir
					sprk.Roll(speed, heading(dir))
					status(fmt.Sprintf("Rolling %s at speed %d", map[byte]string{'w': "forward", 'a': "left", 's': "back", 'd': "right"}[b], speed))
				}
			case ' ':
				direction = -1
				sprk.Stop()
				status("Stopped")
			case '1', '2', '3', '4', '5':
				speed = speeds[b]
				if direction >= 0 {
					sprk.Roll(speed, heading(direction))
				}
				status(fmt.Sprintf("Speed %c (%d)", b, speed))
			case 'q', 'e':
				if b == 'q' {
					offset -= 15
				} else {
					offset += 15
				}
				if direction >= 0 {
					// rolling: steer onto the new heading and keep going.
					// Holding Q/E stops W from auto-repeating, so count it
					// as "still driving" to avoid stopping mid-turn.
					lastDrive = time.Now()
					sprk.Roll(speed, heading(direction))
				} else {
					sprk.Roll(0, heading(0)) // stopped: spin in place to aim
				}
				status(fmt.Sprintf("Rotated to %d degrees", ((offset%360)+360)%360))
			case '[', ']':
				if b == '[' {
					brightness -= 10
				} else {
					brightness += 10
				}
				brightness = max(0, min(100, brightness))
				setLights()
				status(fmt.Sprintf("Lights %d%%", brightness))
			case 'x', 3: // 3 = Ctrl+C in raw mode
				break loop
			}
		case <-ticker.C:
			if direction >= 0 && time.Since(lastDrive) > holdTimeout {
				direction = -1
				sprk.Stop()
				status("Stopped")
			}
		}
	}

	_ = term.Restore(int(os.Stdin.Fd()), oldState)
	fmt.Println("\nStopping robot...")
	shutdown(robot, sprk)
	fmt.Println("Bye!")
}

func shutdown(robot *gobot.Robot, sprk *sphero.SPRKPlusDriver) {
	sprk.Stop()
	time.Sleep(200 * time.Millisecond) // let the stop command reach the robot
	if err := robot.Stop(); err != nil {
		// Disconnect hiccups are harmless; don't report them as a failure.
		fmt.Println("(note while disconnecting:", err, ")")
	}
}
