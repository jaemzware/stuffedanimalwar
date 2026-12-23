#!/usr/bin/env python3
"""
Raspberry Pi Camera WebRTC Broadcaster
Connects to stuffedanimalwar camera endpoints and broadcasts Pi camera feed
"""

import asyncio
import json
import logging
import os
import re
import time
from typing import Dict
import ssl

import socketio
from aiortc import RTCPeerConnection, RTCSessionDescription, VideoStreamTrack, RTCConfiguration, RTCIceServer
from aiortc.contrib.media import MediaPlayer, MediaRelay
from aiortc.mediastreams import MediaStreamError
from aiortc.sdp import candidate_from_sdp
from av import VideoFrame
from fractions import Fraction

# Try to import camera libraries
import numpy as np

try:
    import cv2
    OPENCV_AVAILABLE = True
except ImportError:
    OPENCV_AVAILABLE = False
    logging.warning("opencv not available")

try:
    from picamera2 import Picamera2
    PICAMERA_AVAILABLE = True
except ImportError:
    PICAMERA_AVAILABLE = False
    logging.warning("picamera2 not available")

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    force=True  # the import-time logging.warning() calls above already configured root at WARNING
)
logger = logging.getLogger(__name__)

# Video defaults, overridable in pi_camera_config.json. Kept low so a Pi on battery or with
# little RAM stays stable.
DEFAULT_VIDEO = {"video_width": 640, "video_height": 480, "video_fps": 15}
VIDEO_CLOCK_RATE = 90000  # RTP video clock


def positive_int(config: dict, key: str) -> int:
    """Read a whole number above 0 from config, falling back to the default if it's invalid."""
    value = config.get(key)
    if type(value) is int and value > 0:
        return value
    logger.warning(f"Invalid {key}={value!r} in config, using {DEFAULT_VIDEO[key]}")
    return DEFAULT_VIDEO[key]


def find_microphone(pcm_list: str = "/proc/asound/pcm"):
    """ALSA name of the first recording device (e.g. a webcam's built-in mic), or None."""
    try:
        with open(pcm_list) as f:
            for line in f:
                # e.g. "02-00: USB Audio : USB Audio : capture 1"
                match = re.match(r"(\d+)-(\d+):.*\bcapture\b", line)
                if match:
                    # plughw converts to whatever sample rate and channels we ask for
                    return f"plughw:{int(match[1])},{int(match[2])}"
    except OSError as e:
        logger.warning(f"Could not list audio devices: {e}")
    return None


class PiCameraTrack(VideoStreamTrack):
    """
    Video track that streams from USB camera or Raspberry Pi camera
    """
    def __init__(self, width: int, height: int, fps: int):
        super().__init__()
        self.width = width
        self.height = height
        self.fps = fps
        self.clock_start = None
        self.last_pts = 0
        self.camera = None
        self.camera_type = None

        # Health check / reconnect settings
        self.consecutive_failures = 0
        self.max_failures_before_reconnect = 10  # Reconnect after 10 failed frames
        self.last_successful_frame_time = None
        self.reconnect_cooldown = 5.0  # Seconds to wait between reconnect attempts
        self.last_reconnect_attempt = 0

        # Initialize camera
        self._init_camera()

    def _init_camera(self):
        """Initialize or reinitialize the camera"""
        # Release existing camera if any
        if self.camera:
            try:
                if self.camera_type == "usb":
                    self.camera.release()
                elif self.camera_type == "csi":
                    self.camera.stop()
                    self.camera.close()
                logger.info(f"Released existing {self.camera_type} camera for reinitialization")
            except Exception as e:
                logger.warning(f"Error releasing camera during reinit: {e}")
            self.camera = None
            self.camera_type = None

        # Try USB camera first (OpenCV)
        if OPENCV_AVAILABLE:
            try:
                # Use V4L2 directly: OpenCV's default GStreamer backend can fail with
                # "Internal data stream error" on USB webcams.
                cap = cv2.VideoCapture(0, cv2.CAP_V4L2)
                if cap.isOpened():
                    # Ask for MJPEG (must be set before the size): many USB 2.0 webcams
                    # can't deliver uncompressed 720p at 30 fps.
                    cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
                    # Set camera properties for better quality
                    cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
                    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
                    cap.set(cv2.CAP_PROP_FPS, self.fps)
                    # Read a test frame to verify camera is working
                    ret, _ = cap.read()
                    if ret:
                        self.camera = cap
                        self.camera_type = "usb"
                        self.consecutive_failures = 0
                        self.last_successful_frame_time = time.time()
                        # The webcam picks its nearest supported mode, so log what we really got
                        logger.info(
                            "USB Camera initialized successfully "
                            f"({int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))}x{int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))} "
                            f"@ {cap.get(cv2.CAP_PROP_FPS):g} fps)"
                        )
                    else:
                        logger.warning("USB camera opened but failed to read test frame")
                        cap.release()
                else:
                    cap.release()
            except Exception as e:
                logger.error(f"Failed to initialize USB Camera: {e}")

        # Try Pi Camera Module if USB camera not found
        if not self.camera and PICAMERA_AVAILABLE:
            try:
                picam = Picamera2()
                # Configure for video streaming
                config = picam.create_video_configuration(
                    main={"size": (self.width, self.height), "format": "RGB888"},
                    controls={"FrameRate": self.fps}
                )
                picam.configure(config)
                picam.start()
                self.camera = picam
                self.camera_type = "csi"
                self.consecutive_failures = 0
                self.last_successful_frame_time = time.time()
                logger.info("Pi Camera Module (CSI) initialized successfully")
            except Exception as e:
                logger.error(f"Failed to initialize Pi Camera Module: {e}")

        if not self.camera:
            logger.warning("No camera found - using test pattern")

        self.last_reconnect_attempt = time.time()

    async def next_timestamp(self):
        """Pace frames at self.fps (aiortc's own version is fixed at 30 fps)."""
        if self.readyState != "live":
            raise MediaStreamError
        if self.clock_start is None:
            self.clock_start = time.monotonic()
        else:
            target = self.last_pts + VIDEO_CLOCK_RATE // self.fps
            wait = self.clock_start + target / VIDEO_CLOCK_RATE - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            else:
                # Running behind: stamp with the real time so delay doesn't build up
                target = int((time.monotonic() - self.clock_start) * VIDEO_CLOCK_RATE)
                await asyncio.sleep(0)
            self.last_pts = target
        return self.last_pts, Fraction(1, VIDEO_CLOCK_RATE)

    async def recv(self):
        """
        Generate video frames from USB camera, Pi camera, or test pattern
        """
        pts, time_base = await self.next_timestamp()

        if self.camera:
            try:
                if self.camera_type == "usb":
                    # Capture frame from USB camera via OpenCV
                    ret, frame_bgr = self.camera.read()
                    if ret and frame_bgr is not None and frame_bgr.size > 0:
                        # Convert BGR to RGB
                        frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
                        frame = VideoFrame.from_ndarray(frame_rgb, format="rgb24")
                        frame.pts = pts
                        frame.time_base = time_base
                        # Reset failure counter on success
                        self.consecutive_failures = 0
                        self.last_successful_frame_time = time.time()
                        return frame
                    else:
                        self.consecutive_failures += 1
                        logger.warning(f"Failed to read from USB camera (failure {self.consecutive_failures}/{self.max_failures_before_reconnect})")
                elif self.camera_type == "csi":
                    # Capture frame from Pi Camera Module
                    array = self.camera.capture_array()
                    if array is not None and array.size > 0:
                        frame = VideoFrame.from_ndarray(array, format="rgb24")
                        frame.pts = pts
                        frame.time_base = time_base
                        # Reset failure counter on success
                        self.consecutive_failures = 0
                        self.last_successful_frame_time = time.time()
                        return frame
                    else:
                        self.consecutive_failures += 1
                        logger.warning(f"Failed to capture from CSI camera (failure {self.consecutive_failures}/{self.max_failures_before_reconnect})")
            except Exception as e:
                self.consecutive_failures += 1
                logger.error(f"Error capturing from {self.camera_type} camera (failure {self.consecutive_failures}): {e}")

        # Check if we should attempt to reconnect the camera
        time_since_reconnect = time.time() - self.last_reconnect_attempt
        should_reconnect = (
            self.consecutive_failures >= self.max_failures_before_reconnect and
            time_since_reconnect >= self.reconnect_cooldown
        )

        if should_reconnect:
            logger.info(f"Attempting camera reconnection after {self.consecutive_failures} failures...")
            self._init_camera()
            if self.camera:
                logger.info("Camera reconnected successfully!")
            else:
                logger.warning("Camera reconnection failed, continuing with test pattern")

        # Generate test pattern (color bars)
        width, height = self.width, self.height

        # Create color bars
        img = np.zeros((height, width, 3), dtype=np.uint8)
        bar_width = width // 7
        colors = [
            (255, 255, 255),  # White
            (255, 255, 0),    # Yellow
            (0, 255, 255),    # Cyan
            (0, 255, 0),      # Green
            (255, 0, 255),    # Magenta
            (255, 0, 0),      # Red
            (0, 0, 255),      # Blue
        ]

        for i, color in enumerate(colors):
            start_x = i * bar_width
            end_x = start_x + bar_width if i < 6 else width
            img[:, start_x:end_x] = color

        frame = VideoFrame.from_ndarray(img, format="rgb24")
        frame.pts = pts
        frame.time_base = time_base

        return frame

    def stop(self):
        """Clean up camera resources"""
        super().stop()
        if self.camera:
            try:
                if self.camera_type == "usb":
                    self.camera.release()
                    logger.info("USB camera released")
                elif self.camera_type == "csi":
                    self.camera.stop()
                    self.camera.close()
                    logger.info("Pi Camera Module stopped and closed")
            except Exception as e:
                logger.error(f"Error stopping {self.camera_type} camera: {e}")


class CameraBroadcaster:
    """
    Manages WebRTC connections to multiple camera endpoints
    """
    def __init__(self, server_url: str, camera_name: str, endpoints: list, verify_ssl: bool = False,
                 video_width: int = DEFAULT_VIDEO["video_width"],
                 video_height: int = DEFAULT_VIDEO["video_height"],
                 video_fps: int = DEFAULT_VIDEO["video_fps"],
                 microphone_enabled: bool = False):
        self.server_url = server_url
        self.camera_name = camera_name
        self.endpoints = endpoints
        self.verify_ssl = verify_ssl
        self.video_width = video_width
        self.video_height = video_height
        self.video_fps = video_fps
        self.microphone_enabled = microphone_enabled

        # Socket.io client
        self.sio = socketio.AsyncClient(
            ssl_verify=verify_ssl,
            logger=logger,
            engineio_logger=logger
        )

        # Track peer connections per endpoint
        self.peer_connections: Dict[str, Dict[str, RTCPeerConnection]] = {}
        # One camera source, fanned out to every peer through a relay. Each peer gets its own
        # proxy track, so closing a peer stops only its proxy, never the camera itself.
        self.video_track = None
        self.audio_track = None  # microphone, shared the same way
        self.relay = MediaRelay()

        # Setup Socket.io event handlers
        self.setup_socketio_handlers()

    def setup_socketio_handlers(self):
        """Setup Socket.io event handlers for all endpoints"""

        @self.sio.event
        async def connect():
            logger.info("Connected to Socket.io server")
            await self.send_name_updates()

        @self.sio.event
        async def disconnect():
            logger.warning("Disconnected from Socket.io server")

        @self.sio.event
        async def connect_error(data):
            logger.error(f"Connection error: {data}")

        # Use catch-all to manually route events to handlers
        @self.sio.on("*")
        async def catch_all(event, data):
            logger.info(f"CATCH-ALL TRIGGERED: event='{event}'")
            # Route camera events to appropriate handlers
            for endpoint in self.endpoints:
                prefix = f"{endpoint}camera"
                logger.info(f"DEBUG: Checking endpoint='{endpoint}', prefix='{prefix}', looking for '{prefix}connect'")

                if event == f"{prefix}connect":
                    logger.info(f"Routing {event} to handle_peer_join")
                    await self.handle_peer_join(endpoint, data)
                elif event == f"{prefix}reconnect":
                    logger.info(f"Routing {event} to handle_reconnect_request")
                    await self.handle_reconnect_request(endpoint, data)
                elif event == f"{prefix}voiceoffer":
                    await self.handle_remote_offer(endpoint, data)
                elif event == f"{prefix}voiceanswer":
                    await self.handle_remote_answer(endpoint, data)
                elif event == f"{prefix}voiceicecandidate":
                    await self.handle_remote_ice_candidate(endpoint, data)
                elif event == f"{prefix}disconnect":
                    await self.handle_peer_leave(endpoint, data)
                elif event == f"{prefix}requestroster":
                    await self.handle_roster_request(endpoint, data)
                elif event == f"{prefix}rosterresponse":
                    await self.handle_roster_response(endpoint, data)

    async def send_name_updates(self):
        """Send camera name to all endpoints"""
        for endpoint in self.endpoints:
            event_name = f"{endpoint}camera" + "nameupdate"
            await self.sio.emit(event_name, {"cameraName": self.camera_name})
            logger.info(f"Sent name update to {endpoint}: {self.camera_name}")

    def _open_microphone(self):
        """Open the microphone if enabled and not already open. Video carries on without it."""
        if not self.microphone_enabled:
            return
        if self.audio_track and self.audio_track.readyState == "live":
            return
        self.audio_track = None
        device = find_microphone()
        if not device:
            logger.warning("Microphone enabled but none found - sending video only")
            return
        try:
            self.audio_track = MediaPlayer(device, format="alsa").audio
            logger.info(f"Microphone opened ({device})")
        except Exception as e:
            logger.error(f"Failed to open microphone {device}: {e} - sending video only")

    @staticmethod
    def _send_only(pc: RTCPeerConnection):
        """Refuse media from viewers. Nothing here plays it, and aiortc keeps every unread
        frame, so a viewer's own camera would fill the Pi's memory within a minute or so."""
        for transceiver in pc.getTransceivers():
            transceiver.direction = "sendonly" if transceiver.sender.track else "inactive"

    async def create_peer_connection(self, endpoint: str, peer_id: str) -> RTCPeerConnection:
        """Create a new RTCPeerConnection for a peer"""

        configuration = RTCConfiguration(
            iceServers=[
                RTCIceServer(urls=["stun:stun.l.google.com:19302"]),
                RTCIceServer(urls=["stun:stun1.l.google.com:19302"]),
                # OpenRelay free TURN servers (provided by Metered.ca)
                RTCIceServer(
                    urls=["turn:openrelay.metered.ca:80"],
                    username="openrelayproject",
                    credential="openrelayproject"
                ),
                RTCIceServer(
                    urls=["turn:openrelay.metered.ca:443"],
                    username="openrelayproject",
                    credential="openrelayproject"
                ),
                RTCIceServer(
                    urls=["turn:openrelay.metered.ca:443?transport=tcp"],
                    username="openrelayproject",
                    credential="openrelayproject"
                ),
            ]
        )
        pc = RTCPeerConnection(configuration=configuration)

        # Store peer connection
        if endpoint not in self.peer_connections:
            self.peer_connections[endpoint] = {}
        self.peer_connections[endpoint][peer_id] = pc

        # Add video track (camera opens on first viewer, see _release_camera_if_idle for closing)
        if not self.video_track or self.video_track.readyState == "ended":
            self.video_track = PiCameraTrack(self.video_width, self.video_height, self.video_fps)

        pc.addTrack(self.relay.subscribe(self.video_track))
        logger.info(f"Added video track to peer connection for {endpoint}/{peer_id}")
        self._open_microphone()
        if self.audio_track:
            pc.addTrack(self.relay.subscribe(self.audio_track))
            logger.info(f"Added audio track to peer connection for {endpoint}/{peer_id}")
        self._send_only(pc)

        # Setup event handlers
        @pc.on("icecandidate")
        async def on_icecandidate(candidate):
            if candidate:
                event_name = f"{endpoint}camera" + "voiceicecandidate"
                await self.sio.emit(event_name, {
                    "candidate": {
                        "candidate": candidate.candidate,
                        "sdpMid": candidate.sdpMid,
                        "sdpMLineIndex": candidate.sdpMLineIndex,
                    },
                    "to": peer_id
                })
                logger.debug(f"Sent ICE candidate to {endpoint}/{peer_id}")

        @pc.on("connectionstatechange")
        async def on_connectionstatechange():
            logger.info(f"Connection state for {endpoint}/{peer_id}: {pc.connectionState}")
            if pc.connectionState in ["failed", "closed"]:
                # Only clean up if this pc is still the current one (it may have been replaced)
                if self.peer_connections.get(endpoint, {}).get(peer_id) is pc:
                    await self.cleanup_peer_connection(endpoint, peer_id)

        return pc

    @property
    def my_id(self):
        """Our socket id as the server and browsers see it (the namespace sid).
        self.sio.sid is the Engine.IO transport id, which no one else ever sees."""
        return self.sio.get_sid('/')

    def _should_offer(self, peer_id: str) -> bool:
        """Same rule as template-camera.html ensurePeerConnection():
        exactly one side of each pair offers - the one with the LOWER socket id."""
        return bool(self.my_id) and self.my_id < peer_id

    async def _send_offer(self, endpoint: str, peer_id: str):
        pc = await self.create_peer_connection(endpoint, peer_id)
        offer = await pc.createOffer()
        await pc.setLocalDescription(offer)  # aiortc gathers all ICE candidates into the SDP here
        await self.sio.emit(f"{endpoint}camera" + "voiceoffer", {
            "offer": {
                "type": pc.localDescription.type,
                "sdp": pc.localDescription.sdp,
            },
            "to": peer_id,
            "cameraName": self.camera_name
        })
        logger.info(f"Sent offer to {endpoint}/{peer_id}")

    async def ensure_peer_connection(self, endpoint: str, peer_id: str):
        """Offer to peer_id if we're the lower id and have no live connection; otherwise wait for its offer."""
        if not peer_id or peer_id == self.my_id:
            return
        existing = self.peer_connections.get(endpoint, {}).get(peer_id)
        if existing and existing.signalingState != "closed":
            return
        if self._should_offer(peer_id):
            await self._send_offer(endpoint, peer_id)
        else:
            logger.info(f"Waiting for offer from {endpoint}/{peer_id} (they have lower id)")

    async def handle_peer_join(self, endpoint: str, data: dict):
        """Handle new peer joining the room"""
        peer_id = data.get("userId")
        logger.info(f"Peer joined {endpoint}: {peer_id}")
        await self.ensure_peer_connection(endpoint, peer_id)

    async def handle_roster_request(self, endpoint: str, data: dict):
        """A peer (usually a browser that just joined) wants to know who is here."""
        peer_id = data.get("userId")
        if not peer_id or peer_id == self.my_id:
            return
        if data.get("reset"):
            await self.cleanup_peer_connection(endpoint, peer_id)
        await self.sio.emit(f"{endpoint}camera" + "rosterresponse", {
            "to": peer_id,
            "cameraName": self.camera_name,
            "cameraNames": {}
        })
        await self.ensure_peer_connection(endpoint, peer_id)

    async def handle_roster_response(self, endpoint: str, data: dict):
        await self.ensure_peer_connection(endpoint, data.get("from"))

    async def handle_reconnect_request(self, endpoint: str, data: dict):
        """Handle reconnect request from existing peer"""
        peer_id = data.get("userId")
        if not peer_id or peer_id == self.my_id:
            return
        target = data.get("to")
        if target and target != "broadcast" and target != self.my_id:
            return
        logger.info(f"Reconnect request from {endpoint}/{peer_id}")
        await self.cleanup_peer_connection(endpoint, peer_id)
        await self.ensure_peer_connection(endpoint, peer_id)

    async def handle_remote_offer(self, endpoint: str, data: dict):
        """Handle incoming offer from a peer. We are always the 'polite' side:
        a colliding offer of ours is discarded in favour of theirs."""
        peer_id = data.get("from")
        offer = data.get("offer")
        if not peer_id or not offer or peer_id == self.my_id:
            return

        logger.info(f"Received offer from {endpoint}/{peer_id}")

        pc = self.peer_connections.get(endpoint, {}).get(peer_id)
        if pc is None or pc.signalingState != "stable" or pc.connectionState in ("failed", "closed"):
            # No usable connection, or our own offer is pending (aiortc has no rollback): start fresh
            if pc is not None:
                await self.cleanup_peer_connection(endpoint, peer_id)
            pc = await self.create_peer_connection(endpoint, peer_id)

        await pc.setRemoteDescription(RTCSessionDescription(
            sdp=offer["sdp"],
            type=offer["type"]
        ))
        self._send_only(pc)  # again, as the offer may have added viewer tracks
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)

        await self.sio.emit(f"{endpoint}camera" + "voiceanswer", {
            "answer": {
                "type": pc.localDescription.type,
                "sdp": pc.localDescription.sdp,
            },
            "to": peer_id,
            "cameraName": self.camera_name
        })
        logger.info(f"Sent answer to {endpoint}/{peer_id}")

    async def handle_remote_answer(self, endpoint: str, data: dict):
        """Handle incoming answer from a peer"""
        peer_id = data.get("from")
        answer = data.get("answer")
        if not peer_id or not answer:
            return

        pc = self.peer_connections.get(endpoint, {}).get(peer_id)
        if not pc:
            logger.warning(f"No peer connection found for {endpoint}/{peer_id}")
            return
        if pc.signalingState != "have-local-offer":
            logger.info(f"Ignoring stale answer from {endpoint}/{peer_id} (state: {pc.signalingState})")
            return

        logger.info(f"Received answer from {endpoint}/{peer_id}")
        await pc.setRemoteDescription(RTCSessionDescription(
            sdp=answer["sdp"],
            type=answer["type"]
        ))

    async def handle_remote_ice_candidate(self, endpoint: str, data: dict):
        """Handle incoming (trickled) ICE candidate from a browser peer"""
        peer_id = data.get("from")
        candidate_data = data.get("candidate")
        if not peer_id or not candidate_data or not candidate_data.get("candidate"):
            return

        pc = self.peer_connections.get(endpoint, {}).get(peer_id)
        if not pc or pc.remoteDescription is None:
            logger.debug(f"Dropping ICE candidate from {endpoint}/{peer_id} (no connection/remote description yet)")
            return

        try:
            sdp = candidate_data["candidate"]
            if sdp.startswith("candidate:"):
                sdp = sdp[len("candidate:"):]
            candidate = candidate_from_sdp(sdp)
            candidate.sdpMid = candidate_data.get("sdpMid")
            candidate.sdpMLineIndex = candidate_data.get("sdpMLineIndex")
            await pc.addIceCandidate(candidate)
        except Exception as e:
            logger.debug(f"Ignoring bad ICE candidate from {endpoint}/{peer_id}: {e}")

    async def handle_peer_leave(self, endpoint: str, data: dict):
        """Handle peer leaving the room"""
        peer_id = data.get("userId")
        if not peer_id:
            return

        logger.info(f"Peer left {endpoint}: {peer_id}")
        await self.cleanup_peer_connection(endpoint, peer_id)

    async def cleanup_peer_connection(self, endpoint: str, peer_id: str):
        """Clean up a peer connection"""
        # Remove before closing: close() fires connectionstatechange, which calls back in here
        pc = self.peer_connections.get(endpoint, {}).pop(peer_id, None)
        if pc is None:
            return
        await pc.close()
        logger.info(f"Cleaned up peer connection for {endpoint}/{peer_id}")
        self._release_camera_if_idle()

    def _release_camera_if_idle(self):
        """Turn the camera and microphone off when no viewer is left; the next viewer reopens them."""
        if any(self.peer_connections.values()):
            return
        if self.video_track:
            self.video_track.stop()
            self.video_track = None
            logger.info("No viewers left, camera off")
        if self.audio_track:
            self.audio_track.stop()
            self.audio_track = None
            logger.info("No viewers left, microphone off")

    async def start(self):
        """Start the broadcaster"""
        logger.info(f"Connecting to {self.server_url}")
        logger.info(f"Broadcasting to endpoints: {', '.join(self.endpoints)}")
        logger.info(f"Camera name: {self.camera_name}")
        logger.info(f"Video: {self.video_width}x{self.video_height} @ {self.video_fps} fps")
        logger.info(f"Microphone: {'on' if self.microphone_enabled else 'off'}")

        # The server scopes every socket to ONE endpoint via the ?endpoint= handshake
        # query (index.js io.on('connection')). Without it, all camera events are ignored.
        if len(self.endpoints) > 1:
            logger.warning(f"Only one endpoint per connection is supported; using '{self.endpoints[0]}'")
            self.endpoints = self.endpoints[:1]
        sep = '&' if '?' in self.server_url else '?'
        connect_url = f"{self.server_url}{sep}endpoint={self.endpoints[0]}"

        # Connect to Socket.io server
        await self.sio.connect(
            connect_url,
            transports=['websocket']
        )

        # Wait forever
        await self.sio.wait()

    async def stop(self):
        """Stop the broadcaster and clean up resources"""
        logger.info("Stopping broadcaster...")

        # Close all peer connections
        for endpoint in list(self.peer_connections.keys()):
            for peer_id in list(self.peer_connections[endpoint].keys()):
                await self.cleanup_peer_connection(endpoint, peer_id)

        # Stop video track
        if self.video_track:
            self.video_track.stop()
        if self.audio_track:
            self.audio_track.stop()

        # Disconnect from Socket.io
        await self.sio.disconnect()

        logger.info("Broadcaster stopped")


async def main():
    """Main entry point"""

    # Load configuration from environment or config file
    config_file = os.environ.get("PI_CAMERA_CONFIG", "pi_camera_config.json")

    # Default configuration
    config = {
        "server_url": "https://localhost:55556",
        "camera_name": "📹 Pi Camera",
        "endpoints": ["jim", "katie", "jacob", "maddie", "mark", "nina", "onboard"],
        "verify_ssl": False,
        **DEFAULT_VIDEO,
        "microphone_enabled": False
    }

    # Load from file if exists
    if os.path.exists(config_file):
        try:
            with open(config_file, 'r') as f:
                file_config = json.load(f)
                config.update(file_config)
            logger.info(f"Loaded configuration from {config_file}")
        except Exception as e:
            logger.warning(f"Failed to load config file: {e}, using defaults")

    # Override with environment variables if set
    if os.environ.get("SERVER_URL"):
        config["server_url"] = os.environ.get("SERVER_URL")
    if os.environ.get("CAMERA_NAME"):
        config["camera_name"] = os.environ.get("CAMERA_NAME")
    if os.environ.get("ENDPOINTS"):
        config["endpoints"] = os.environ.get("ENDPOINTS").split(",")

    if not isinstance(config["microphone_enabled"], bool):
        logger.warning(f"microphone_enabled must be true or false, not {config['microphone_enabled']!r}: leaving it off")
        config["microphone_enabled"] = False

    # Create and start broadcaster
    broadcaster = CameraBroadcaster(
        server_url=config["server_url"],
        camera_name=config["camera_name"],
        endpoints=config["endpoints"],
        verify_ssl=config["verify_ssl"],
        video_width=positive_int(config, "video_width"),
        video_height=positive_int(config, "video_height"),
        video_fps=positive_int(config, "video_fps"),
        microphone_enabled=config["microphone_enabled"]
    )

    try:
        await broadcaster.start()
    except KeyboardInterrupt:
        logger.info("Received keyboard interrupt")
    except Exception as e:
        logger.error(f"Error: {e}", exc_info=True)
    finally:
        await broadcaster.stop()


if __name__ == "__main__":
    asyncio.run(main())
