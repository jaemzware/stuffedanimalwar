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

## Installation

**Choose your installation path:**

- **Pi Zero 2 W with Raspberry Pi OS Lite (64-bit)**: Follow the standard installation below
- **Pi 4 or Pi 5 with full Raspberry Pi OS (64-bit) (hostname is always `marginalway`)**: Use `install-pi4-pi5.sh` (see Alternative Installation below)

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

**`Host key for stuffedanimalwar.local has changed` / `Host key verification failed`?** Expected when you connect to a different Pi than before (or the same Pi after re-flashing): every Pi answers to `stuffedanimalwar.local` but has its own SSH key, and your computer remembers the old one in `~/.ssh/known_hosts`. Remove all of its saved entries for that name, then connect again and answer `yes` to trust the new key:

```bash
ssh-keygen -R stuffedanimalwar.local
ssh-keygen -R 10.42.0.1      # only if you have also SSH'd in by the AP address
ssh jaemzware@stuffedanimalwar.local
```

(Pi 4 / Pi 5 installs use their own hostname, e.g. `ssh-keygen -R marginalway.local`.) Only do this when you know you switched Pis or re-flashed; otherwise a changed key can mean something else is answering to that name.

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
# Pi Zero 2 W: set MEDIA_UPLOAD_MAX_MB=500 in .env (its WiFi is slow; see .env.example).
# Or skip this step: install-pizero2w.sh creates a .env with 500 if none exists.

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
sudo ./install-pizero2w.sh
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

# Nginx logs
sudo tail -f /var/log/nginx/error.log
```

## File Structure

```
/home/jaemzware/
├── stuffedanimalwar/
│   ├── pisetup/
│   │   ├── install-pizero2w.sh           # Installation script (Pi Zero 2 W, OS Lite)
│   │   ├── install-pi4-pi5.sh            # Installation script (Pi 4 / Pi 5, full OS, marginalway hostname)
│   │   ├── wifi-manager.sh               # WiFi fallback logic
│   │   ├── wifi-manager.service          # Systemd service for WiFi
│   │   ├── generate-certs.sh             # SSL certificate generation
│   │   ├── setup-endpoint.js             # WiFi setup web interface
│   │   ├── stuffedanimalwar.service      # App service file
│   │   ├── analogarchive.service         # AnalogArchive service file
│   │   ├── nginx-stuffedanimalwar.conf   # Nginx reverse proxy (stuffedanimalwar hostname)
│   │   ├── nginx-marginalway.conf        # Nginx reverse proxy (marginalway hostname)
│   │   └── README.md                     # This file
│   ├── sslcert/                          # Generated SSL certificates
│   │   ├── cert.pem
│   │   └── key.pem
│   ├── wifi-credentials.json             # Saved WiFi credentials (created via /setup)
│   └── index.js                          # Main application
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

To change these, edit `install-pizero2w.sh` before running.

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
---

### Alternative Installation: Pi 4 / Pi 5 with Full OS (`marginalway`)

If you have a **Raspberry Pi 4 or Pi 5** with the **full 64-bit Raspberry Pi OS**, use this installer. It sets the hostname to `marginalway` (instead of `stuffedanimalwar`):

```bash
cd /home/jaemzware/stuffedanimalwar/pisetup
chmod +x install-pi4-pi5.sh

sudo ./install-pi4-pi5.sh
```

**The hostname is hardcoded to `marginalway`:**
- Set the hostname to `marginalway` in Raspberry Pi Imager. If you choose a different one, the installer **overwrites it** with `marginalway`.
- Custom hostnames are not currently supported. The script accepts a hostname argument, but don't use it: `generate-certs.sh` (SSL certificate) and `nginx-marginalway.conf` (including the HTTP → HTTPS redirect) still use `marginalway.local`.
- For the same reason, keep `marginalway` as the Device Hostname on the `/setup` page.
- Avoid running two of these Pis on the same network, since their hostnames will conflict.

This variant:
- ✅ Works with Raspberry Pi 5 and full OS (64-bit)
- ✅ Includes all dual WiFi setup features
- ✅ Uses `nginx-marginalway.conf` for `marginalway.local`
- ✅ Access services at `https://marginalway.local/`
- ✅ Enables VNC (remote desktop)

**Remote Desktop (VNC):**

The installer turns VNC on. Connect with a VNC viewer (e.g. RealVNC Viewer or TigerVNC) to `marginalway.local` (port 5900) and log in as `jaemzware` with your Pi password. VNC shares the desktop, so the Pi must boot to the desktop, not the console.

To turn it on for a Pi that is already installed:

```bash
sudo raspi-config nonint do_vnc 0   # 0 = on, 1 = off
```

**Suggested Credentials:**

These are the recommended credentials for this installation (based on the initial setup):

- **Username:** `jaemzware`
- **SSH Password:** `marginal`
- **Hostname:** `marginalway` (required)
- **SMB Password:** `marginalway`
- **WiFi SSID:** `StuffedAnimalWAP`
- **WiFi Password:** `stuffedanimal`

After installation, the Pi will boot into AP mode. Connect to **StuffedAnimalWAP** (password: **stuffedanimal**) and configure your home WiFi at `https://marginalway.local/setup`.

## Support

For issues or questions:
- GitHub: https://github.com/jaemzware/stuffedanimalwar
- Check logs using journalctl commands above

## License

© 2025 Jaemzware LLC