#!/bin/bash

# WiFi Manager - Connects to home WiFi or falls back to AP mode
# Part of StuffedAnimalWar by Jaemzware LLC

CREDS_FILE="/home/jaemzware/stuffedanimalwar/wifi-credentials.json"
AP_CONNECTION="StuffedAnimalWAP"
HOME_CONNECTION="HomeWiFi"
MAX_WAIT=30  # seconds to wait for home WiFi connection

log() {
    echo "[WiFi Manager] $1"
    logger -t wifi-manager "$1"
}

# Detect correct LED path for this Pi model
detect_led_path() {
    if [ -d "/sys/class/leds/led0" ]; then
        echo "/sys/class/leds/led0"
    elif [ -d "/sys/class/leds/ACT" ]; then
        echo "/sys/class/leds/ACT"
    else
        echo ""
    fi
}

LED_PATH=$(detect_led_path)

# LED control functions
setup_led_blink() {
    if [ -z "$LED_PATH" ]; then
        log "LED control not available on this system"
        return
    fi

    log "Starting LED blink indicator"
    echo timer > "$LED_PATH/trigger" 2>/dev/null && \
    echo 100 > "$LED_PATH/delay_on" 2>/dev/null && \
    echo 100 > "$LED_PATH/delay_off" 2>/dev/null

    if [ $? -ne 0 ]; then
        log "Warning: Could not control LED at $LED_PATH"
    fi
}

restore_led() {
    if [ -z "$LED_PATH" ]; then
        return
    fi

    log "Setting LED to solid green"
    echo none > "$LED_PATH/trigger" 2>/dev/null
    echo 1 > "$LED_PATH/brightness" 2>/dev/null

    if [ $? -ne 0 ]; then
        log "Warning: Could not control LED at $LED_PATH"
    fi
}

# Restart Avahi after a network change so it re-announces the hostname cleanly.
# Without this, Avahi can see its own stale announcement from the previous
# interface state (e.g. AP mode) and rename itself to hostname-2.local.
refresh_mdns() {
    log "Restarting avahi-daemon to refresh mDNS hostname"
    systemctl restart avahi-daemon 2>/dev/null || log "Warning: could not restart avahi-daemon"
}

# Recreate the hotspot profile if it's missing (e.g. deleted along with other saved networks).
# Without it, a Pi with no home WiFi can only be reached over Ethernet.
# Keep these settings in sync with install-pi4-pi5.sh and install-pizero2w.sh.
ensure_ap_profile() {
    if nmcli connection show "$AP_CONNECTION" &>/dev/null; then
        return
    fi

    log "Hotspot profile $AP_CONNECTION is missing. Recreating it..."

    # Every model except the Pi Zero 2 uses a fixed channel to avoid driver errors
    local channel_args=(802-11-wireless.channel 6)
    if tr -d '\0' < /proc/device-tree/model 2>/dev/null | grep -q "Raspberry Pi Zero 2"; then
        channel_args=()
    fi

    if nmcli connection add type wifi ifname wlan0 con-name "$AP_CONNECTION" autoconnect no ssid "$AP_CONNECTION" >/dev/null &&
       nmcli connection modify "$AP_CONNECTION" \
            802-11-wireless.mode ap \
            802-11-wireless.band bg \
            "${channel_args[@]}" \
            ipv4.method shared \
            wifi-sec.key-mgmt wpa-psk \
            wifi-sec.psk "stuffedanimal"; then
        log "Hotspot profile recreated"
    else
        log "ERROR: Could not recreate the hotspot profile"
        # Don't leave a half-configured profile behind, so the next boot tries again
        nmcli connection delete "$AP_CONNECTION" &>/dev/null || true
    fi
}

# Give NetworkManager time to fully initialize
log "Waiting for NetworkManager to be ready..."
sleep 5

# Verify NetworkManager is actually running
if ! systemctl is-active --quiet NetworkManager; then
    log "ERROR: NetworkManager is not running!"
    exit 1
fi

ensure_ap_profile

# Ensure AP mode is down before we start
log "Ensuring AP mode is disabled before connection attempt..."
nmcli connection down "$AP_CONNECTION" 2>/dev/null || true

# Check if credentials file exists
if [ ! -f "$CREDS_FILE" ]; then
    log "No credentials file found. Starting in AP mode."
    # Credentials were cleared (e.g. Clear & Reboot on /setup), so forget the saved network too
    if nmcli connection show "$HOME_CONNECTION" &>/dev/null; then
        log "Forgetting saved home WiFi ($HOME_CONNECTION)"
        nmcli connection delete "$HOME_CONNECTION" &>/dev/null || log "Warning: could not delete $HOME_CONNECTION"
    fi
    restore_led
    nmcli connection up "$AP_CONNECTION" 2>/dev/null || log "Failed to start AP mode"
    refresh_mdns
    exit 0
fi

# Credentials exist, try to connect to home WiFi
log "Credentials found. Attempting to connect to home WiFi..."
setup_led_blink  # Start blinking LED

# Read SSID from credentials file
SSID=$(jq -r '.ssid' "$CREDS_FILE")
PASSWORD=$(jq -r '.password' "$CREDS_FILE")

log "Attempting connection to SSID: $SSID"

# Check if connection profile exists, if not create it
if ! nmcli connection show "$HOME_CONNECTION" &>/dev/null; then
    log "Creating new WiFi connection profile for $SSID"
    nmcli connection add type wifi ifname wlan0 con-name "$HOME_CONNECTION" ssid "$SSID"
    nmcli connection modify "$HOME_CONNECTION" wifi-sec.key-mgmt wpa-psk
    nmcli connection modify "$HOME_CONNECTION" wifi-sec.psk "$PASSWORD"
else
    # Update existing connection in case credentials changed
    log "Updating existing connection profile"
    nmcli connection modify "$HOME_CONNECTION" wifi.ssid "$SSID"
    nmcli connection modify "$HOME_CONNECTION" wifi-sec.psk "$PASSWORD"
fi

# Try to connect
log "Bringing up home WiFi connection..."
nmcli connection up "$HOME_CONNECTION" &>/dev/null

# Wait for THIS SPECIFIC connection to become active
log "Waiting up to ${MAX_WAIT}s for connection to establish..."
for i in $(seq 1 $MAX_WAIT); do
    # Check if THIS specific connection is active (not just any connection)
    CONNECTION_STATE=$(nmcli -t -f NAME,STATE connection show --active | grep "^${HOME_CONNECTION}:" | cut -d: -f2)

    if [ "$CONNECTION_STATE" = "activated" ]; then
        log "Successfully connected to home WiFi!"
        restore_led  # Stop blinking, restore normal
        refresh_mdns
        exit 0
    fi
    sleep 1
done

# Failed to connect - fall back to AP mode
log "Failed to connect to home WiFi after ${MAX_WAIT}s."
log "Falling back to AP mode (${AP_CONNECTION})..."
restore_led  # Stop blinking before starting AP
sleep 2  # Give LED time to restore and system to settle

# Ensure home connection is down before starting AP
nmcli connection down "$HOME_CONNECTION" 2>/dev/null || true

# Start AP mode
if nmcli connection up "$AP_CONNECTION" 2>/dev/null; then
    log "AP mode started successfully"
    refresh_mdns
else
    log "ERROR: Failed to start AP mode"
    exit 1
fi

exit 0