# StuffedAnimalWar Pi Setup

Raspberry Pi configuration for dual-mode WiFi operation by Jaemzware LLC.

## Overview

This setup allows your Raspberry Pi to operate in two modes:

1. **AP Mode** - Creates a wireless access point for "in the woods" use (no internet required)
2. **Home WiFi Mode** - Connects to your home network for local LAN access

The Pi automatically falls back to AP mode if it can't connect to your saved WiFi network.

## Hardware Requirements

- Raspberry Pi Zero 2 W (or any Pi with WiFi)
- MicroSD card (8GB minimum)
- Power supply

## Services Included

- **StuffedAnimalWar** - Chat and media sharing platform
- **AnalogArchive** - Audio streaming service (optional)
- **Camera Autostart** - Automatic camera broadcasting to a room (optional)

## Installation

**Choose your installation path:**

- **Pi Zero 2 W with Raspberry Pi OS Lite (64-bit)**: Follow the standard installation below
- **Pi 5 with hostname `marginalway` and full Raspberry Pi OS (64-bit)**: Use `install-marginalway.sh` (see Alternative Installation below)

---

### Alternative Installation: Pi 5 with Full OS and Custom Hostname

If you have a **Raspberry Pi 5** with the **full 64-bit Raspberry Pi OS** and want a custom hostname (instead of `stuffedanimalwar`), use this installer:

```bash
cd /home/jaemzware/stuffedanimalwar/pisetup
chmod +x install-marginalway.sh

# Default hostname (marginalway)
sudo ./install-marginalway.sh

# Or specify a custom hostname for multiple devices
sudo ./install-marginalway.sh marginal1
sudo ./install-marginalway.sh marginal2
sudo ./install-marginalway.sh mycustomname
```

**Hostname Parameter:**
- If no hostname is provided, defaults to `marginalway`
- Hostname must be alphanumeric (hyphens allowed, but not at start/end)
- The script sets the system hostname, Samba netbios name, and displays correct URLs

This variant:
- ✅ Works with Raspberry Pi 5 and full OS (64-bit)
- ✅ Supports custom hostnames for running multiple devices on the same network
- ✅ Includes all dual WiFi setup features
- ✅ Uses `nginx-marginalway.conf` for proper hostname routing
- ✅ Access services at `https://{hostname}.local/`

**Suggested Credentials:**

These are the recommended credentials for this installation (based on the initial setup):

- **Username:** `jaemzware`
- **SSH Password:** `marginal`
- **Hostname:** `marginalway` (or your custom hostname)
- **SMB Password:** `marginalway`
- **WiFi SSID:** `StuffedAnimalWAP`
- **WiFi Password:** `stuffedanimal`

After installation, the Pi will boot into AP mode. Connect to **StuffedAnimalWAP** (password: **stuffedanimal**) and configure your home WiFi at `https://{hostname}.local/setup`.

---

### Standard Installation: Pi Zero 2 W with OS Lite

### 1. Prepare SD Card

Flash Raspberry Pi OS Lite (64-bit) to your SD card using Raspberry Pi Imager.

**Use the 64-bit version.** Node.js no longer provides 32-bit ARM builds, and the installer stops with an error on a 32-bit OS.

**Important Imager Settings:**
- **OS:** Raspberry Pi OS Lite (64-bit)
- **Hostname:** `stuffedanimalwar` (without .local)
- **Username:** `jaemzware` (CRITICAL - scripts expect this exact username)
- **Password:** Set your own password
- **Configure wireless LAN:** **CHECK** and enter your WiFi credentials (temporary, for initial setup only)
  - The Pi Zero 2 W only supports **2.4 GHz** WiFi — it cannot join a 5 GHz-only network
  - This network **must have internet access** during setup — the installer needs it to `apt install` packages and `git clone` the repositories. Once installed, StuffedAnimalWar runs without any internet connection.
- **Wireless LAN country:** **SET** to your country code (e.g. `US`) — REQUIRED. If left blank, WiFi stays blocked on boot and the Pi will not join your network. (Depending on Imager version, this is in the WiFi section or under Localisation settings.)
- **Enable SSH:** **CHECK** (required for initial setup)
- **Enable telemetry:** **UNCHECK** (optional, for privacy)

**Note:** You're configuring WiFi temporarily so you can SSH in and run the installer. After installation, you'll remove these credentials so the Pi starts in AP mode.

### 2. SSH Into the Pi

After flashing the SD card and booting the Pi, SSH into the device:

```bash
ssh jaemzware@stuffedanimalwar.local
```

Use the password you set in the Raspberry Pi Imager settings.

**Pi didn't join your network?** Connect a monitor and keyboard, log in, and check:

```bash
rfkill list              # "Soft blocked: yes" on wlan = WLAN country not set
nmcli device status      # is wlan0 connected?
```

If the WLAN country wasn't set, fix it without re-flashing:

```bash
sudo raspi-config nonint do_wifi_country US   # use your country code
sudo rfkill unblock wifi
sudo reboot
```

If it still doesn't connect, join manually: `sudo nmcli device wifi connect "YourSSID" password "YourPassword"`

**Joined a network without internet access?** Switch to one that has it (required for setup) and remove the wrong one so it doesn't reconnect:

```bash
sudo nmcli device wifi connect "GoodSSID" password "YourPassword"
sudo nmcli connection delete "WrongSSID"
ping -c 3 8.8.8.8        # confirm internet access
```

**macOS: `ssh: connect to host stuffedanimalwar.local port 22: Undefined error: 0`?** macOS is blocking your terminal app from the local network. Go to **System Settings → Privacy & Security → Local Network**, enable the app you're running `ssh` from (Terminal, iTerm, WebStorm, VS Code, etc.), then quit and reopen it.

### 3. Install Git and Clone Repositories

```bash
# Install git (not included in Raspberry Pi OS Lite by default)
sudo apt update
sudo apt install -y git

cd /home/jaemzware

# Clone StuffedAnimalWar (main repository with setup scripts)
git clone https://github.com/jaemzware/stuffedanimalwar.git

# Clone AnalogArchive (optional, for audio streaming)
git clone https://github.com/jaemzware/analogarchivejs.git

cd stuffedanimalwar
```

### 4. Configure Environment Variables

Both applications require `.env` files for configuration:

```bash
# StuffedAnimalWar
cd /home/jaemzware/stuffedanimalwar
cp .env.example .env
# Edit if needed (defaults should work for Pi setup)

# AnalogArchive
cd /home/jaemzware/analogarchivejs
cp .env.example .env
# Edit B2 credentials if you want cloud storage (optional)
```

**Note:** The `.env.example` files are included in the repositories with sensible defaults for Raspberry Pi use. The SSL certificate paths will be automatically populated by the installer.

**SSL Certificates:** AnalogArchive reuses the SSL certificates generated for StuffedAnimalWar - you don't need to create separate certificates. Just ensure your AnalogArchive `.env` file points to the StuffedAnimalWar certificate directory:
```bash
SSL_KEY_PATH=/home/jaemzware/stuffedanimalwar/sslcert/key.pem
SSL_CERT_PATH=/home/jaemzware/stuffedanimalwar/sslcert/cert.pem
```

### 4a. Add Music Files (AnalogArchive only)

If you're using AnalogArchive, create a music directory and add MP3 files:

```bash
# Create music directory
mkdir -p /home/jaemzware/analogarchivejs/music

# Copy MP3 files to the music directory
# You can do this via SCP from your computer:
# scp /path/to/your/songs/*.mp3 jaemzware@stuffedanimalwar.local:/home/jaemzware/analogarchivejs/music/
```

**Note:** AnalogArchive requires at least one MP3 file in the `/music` directory to function properly.

### 5. Install Dependencies

```bash
cd /home/jaemzware/stuffedanimalwar/pisetup
sudo ./install.sh
```

The installer will:
- Install nginx, NetworkManager, and other dependencies
- Generate self-signed SSL certificates
- Configure the access point
- Set up systemd services
- Install and configure Samba file sharing
- Offer to reboot

**Note:** During installation, you will be prompted to set a separate SMB (Samba) password for the `jaemzware` user. This password is used for network file sharing and can be different from your SSH password.

**Choose YES to reboot when prompted.**

After rebooting, the Pi will automatically start in AP mode (since no WiFi credentials are saved yet). Connect to the **StuffedAnimalWAP** access point (password: **stuffedanimal**) and SSH back in:

```bash
ssh jaemzware@stuffedanimalwar.local
```

### 6. Remove Initial WiFi Configuration

Now remove the temporary WiFi credentials that were set in the imager:

```bash
# Remove the WiFi configuration from the imager
sudo rm /etc/NetworkManager/system-connections/preconfigured.nmconnection
```

You're now ready to test the `/setup` page!

### 7. First AP Mode Boot

On first boot (or when no WiFi credentials are saved):
- Pi starts in **AP Mode**
- Connect to WiFi: **StuffedAnimalWAP**
- Password: **stuffedanimal**
- Navigate to: `https://stuffedanimalwar.local/setup`
- Enter your home WiFi credentials
- Pi will reboot and connect to your home network

## Usage

### Accessing Services

**AP Mode (in the woods):**
- Connect to: StuffedAnimalWAP
- StuffedAnimalWar: `https://stuffedanimalwar.local`
- AnalogArchive: `https://stuffedanimalwar.local:55557`

**Home WiFi Mode:**
- Ensure devices are on the same network as the Pi
- StuffedAnimalWar: `https://stuffedanimalwar.local`
- AnalogArchive: `https://stuffedanimalwar.local:55557`

### Resetting WiFi

To return to AP mode:

**Method 1: Delete credentials file**
1. Power off Pi
2. Remove SD card
3. Delete `/home/jaemzware/stuffedanimalwar/wifi-credentials.json`
4. Reinsert card and boot

**Method 2: Automatic fallback**
- If the Pi can't connect to saved WiFi after 60 seconds, it automatically switches to AP mode
- This happens when you take it somewhere without your home WiFi

### Viewing Logs

```bash
# WiFi manager logs
sudo journalctl -u wifi-manager -f

# StuffedAnimalWar logs
sudo journalctl -u stuffedanimalwar -f

# AnalogArchive logs
sudo journalctl -u analogarchive -f

# Camera autostart logs
sudo journalctl -u camera-autostart -f

# Nginx logs
sudo tail -f /var/log/nginx/error.log
```

## Camera Autostart (Optional)

The camera autostart service uses Puppeteer to automatically open a browser, join a room's camera page, and start broadcasting. This allows a Pi with an attached camera to act as a dedicated camera feed without manual intervention.

### How It Works

1. On boot, the service waits for StuffedAnimalWar to start
2. Puppeteer launches Chromium with camera permissions auto-granted
3. Navigates to the specified room's camera page (e.g., `/kitchencamera`)
4. Automatically enables the camera and sets the display name
5. The camera appears as a peer to anyone viewing that room

### Configuration

Edit `/home/jaemzware/camera-autostart.conf`:

```bash
# Domain and port (use localhost for same-Pi, or hostname.local for network)
CAMERA_DOMAIN=localhost:55556

# Room name to join (creates URL: /<room>camera)
CAMERA_ROOM=frontdoor

# Display name shown to other users
CAMERA_NAME=Front Door Cam

# Optional: delay before enabling camera (milliseconds)
# CAMERA_DELAY=3000
```

**Examples:**

| CAMERA_DOMAIN | CAMERA_ROOM | Result URL |
|---------------|-------------|------------|
| `localhost:55556` | `frontdoor` | `https://localhost:55556/frontdoorcamera` |
| `marginalway.local:55556` | `kitchen` | `https://marginalway.local:55556/kitchencamera` |
| `stuffedanimalwar.com` | `lobby` | `https://stuffedanimalwar.com/lobbycamera` |

### Enabling the Service

The camera autostart service is installed but **not enabled by default**. After configuring:

```bash
# Edit the configuration
nano /home/jaemzware/camera-autostart.conf

# Enable the service to start on boot
sudo systemctl enable camera-autostart.service

# Start it now (or reboot)
sudo systemctl start camera-autostart.service

# Check status
sudo systemctl status camera-autostart.service
```

### Disabling the Service

```bash
sudo systemctl disable camera-autostart.service
sudo systemctl stop camera-autostart.service
```

### Manual Testing

You can test the script manually before enabling the service:

```bash
cd /home/jaemzware/stuffedanimalwar
./camera-autostart.sh localhost:55556 testroom "Test Camera"
```

Or test the auto-start URL directly in any browser:
```
https://localhost:55556/testroomcamera?autostart=true&name=Test
```

### Requirements

- System Chromium (pre-installed on Raspberry Pi OS)
- A display (the Pi must boot to desktop, not CLI)
- A USB camera or Pi Camera module

### Troubleshooting Camera Autostart

**Browser doesn't open:**
- Ensure Pi boots to desktop (not CLI): `sudo raspi-config` → System Options → Boot → Desktop
- Check DISPLAY is set: `echo $DISPLAY` (should be `:0`)

**Camera not detected:**
- Test camera manually: `libcamera-hello` or `vcgencmd get_camera`
- Check USB camera: `lsusb`

**Service fails to start:**
- Check logs: `sudo journalctl -u camera-autostart -n 50`
- Verify config file exists: `cat /home/jaemzware/camera-autostart.conf`
- Test manually first (see above)

## File Structure

```
/home/jaemzware/
├── stuffedanimalwar/
│   ├── pisetup/
│   │   ├── install.sh                    # Master installation script (Pi Zero 2 W)
│   │   ├── install-marginalway.sh        # Installation script with custom hostname support
│   │   ├── wifi-manager.sh               # WiFi fallback logic
│   │   ├── wifi-manager.service          # Systemd service for WiFi
│   │   ├── generate-certs.sh             # SSL certificate generation
│   │   ├── setup-endpoint.js             # WiFi setup web interface
│   │   ├── stuffedanimalwar.service      # App service file
│   │   ├── analogarchive.service         # AnalogArchive service file
│   │   ├── camera-autostart.service      # Camera autostart service file
│   │   ├── camera-autostart.conf         # Default camera config (copied to ~/)
│   │   ├── nginx-stuffedanimalwar.conf   # Nginx reverse proxy (stuffedanimalwar hostname)
│   │   ├── nginx-marginalway.conf        # Nginx reverse proxy (marginalway hostname)
│   │   └── README.md                     # This file
│   ├── sslcert/                          # Generated SSL certificates
│   │   ├── cert.pem
│   │   └── key.pem
│   ├── camera-autostart.sh               # Shell script to launch Chromium with camera
│   ├── wifi-credentials.json             # Saved WiFi credentials (created via /setup)
│   └── index.js                          # Main application
├── camera-autostart.conf                 # Camera autostart configuration (edit this)
└── analogarchivejs/                      # Optional: AnalogArchive audio streaming
    ├── music/                            # Music files directory
    └── index.js
```

## Default AP Settings

- **SSID:** StuffedAnimalWAP
- **Password:** stuffedanimal
- **IP Address:** 10.42.0.1 (assigned by NetworkManager's `ipv4.method shared`)
- **DHCP Range:** 10.42.0.x (handed out by NetworkManager's built-in dnsmasq)
- **DNS:** the Pi answers `stuffedanimalwar.local` → `10.42.0.1` for clients that don't use mDNS (e.g. Android)

To change these, edit `install.sh` before running.

## Troubleshooting

**Can't access .local addresses:**
- Ensure avahi-daemon is running: `sudo systemctl status avahi-daemon`
- Try IP address instead: `https://10.42.0.1` (AP mode)
- Confirm the client actually joined StuffedAnimalWAP: it should have a `10.42.0.x` address (macOS: `ipconfig getifaddr en0`). macOS may silently rejoin a network that has internet.
- **macOS: "DNS lookup error" in one browser while Safari works?** macOS blocks third-party apps from the local network (including `.local` name lookups) until you allow them; Apple's own apps like Safari are exempt. Go to **System Settings → Privacy & Security → Local Network**, enable the browser (e.g. DuckDuckGo, Chrome, Firefox), then quit it completely (Cmd+Q) and reopen it. If the browser isn't listed yet, load `https://10.42.0.1` in it once so it asks for permission. (This is the same fix as the `ssh` `Undefined error: 0` item above.)
- **Turn off any VPN** (NordVPN, iCloud Private Relay, etc.). VPNs take over DNS and often block local-network traffic, so `.local` names fail even though the Pi is announcing its name correctly. Background VPN processes don't appear in Force Quit; check **System Settings → VPN** or run `scutil --nc list`.
- **macOS clients:** turn off **Private Wi-Fi Address** for StuffedAnimalWAP (System Settings → Wi-Fi → Details… next to StuffedAnimalWAP → Private Wi-Fi address: Off). Otherwise the Mac may appear as a new device with a different IP on each join.
- Browsers can cache a failed lookup. Chrome: `chrome://net-internals/#dns` → *Clear host cache*. Also disable the browser's *Secure DNS* / DNS-over-HTTPS setting.
- Test name resolution outside the browser on macOS: `dns-sd -G v4 stuffedanimalwar.local` (should print `10.42.0.1`).
- Android browsers generally don't support mDNS `.local` names; the Pi's DNS fallback above should cover them, otherwise use the IP.

**Services won't start:**
- Check logs: `sudo journalctl -u stuffedanimalwar -n 50`
- Verify Node.js is installed: `node --version`

**WiFi won't connect:**
- Check NetworkManager: `sudo systemctl status NetworkManager`
- View saved connections: `nmcli connection show`
- Manually test: `sudo nmcli connection up HomeWiFi`

**Certificate warnings:**
- Expected with self-signed certificates
- Click "Advanced" → "Proceed" in your browser
- Certificate shows "Jaemzware LLC" organization

## Endpoints

**Stuffed Animal War (Port 55556)**
- `https://stuffedanimalwar.local/` - Main chat endpoint index (lists all available rooms: jim, maddie, jacob, katie, mark, nina, frank, bill, ted)
- `https://stuffedanimalwar.local/jim` - Real-time collaborative canvas and chat room (replace 'jim' with any endpoint name)
- `https://stuffedanimalwar.local/picompat` - Chat endpoint using only onboard media (configured via picompat.json for offline/WAP use)
- `https://stuffedanimalwar.local/setup` - WiFi configuration interface (enter credentials; falls back to WAP if connection fails or network unavailable)

**Analog Archive JS (Port 55557)**
- `https://stuffedanimalwar.local:55557/` - Audio player for onboard music folders (scanned from Pi's hard drives)
- `https://stuffedanimalwar.local:55557/analog` - Backblaze B2 bucket audio library (requires home WiFi with gateway)
- `https://stuffedanimalwar.local:55557/live` - Backblaze B2 live recordings library (requires home WiFi with gateway)

## Support

For issues or questions:
- GitHub: https://github.com/jaemzware/stuffedanimalwar
- Check logs using journalctl commands above

## License

© 2025 Jaemzware LLC