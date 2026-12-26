/**
 * jaemzware
 * 
 * * THIS JS FILE REQUIRES utilities.js, stuffedanimalwarmechanics.js
 *
 * THIS FILE HANDLES COMMANDS THAT COME FROM THE SERVER ON THE OTHER END OF THE SOCKET
 *
 * SETS A BUNCH OF CALLBACKS THAT CONTROL THE STUFFEDANIMALWAR GAME BOARD AND THE CHAT BOX - CALLBACKS COME FROM THE SERVICE RUNNING FROM index.js
 *
 * THERE IS A TAP SOCKET HANDLER FOR STUFFEDANIMALWAR GAMEBOARD
 onBaseTapSocketEventDots(tapMsgObject);
 onBaseTapSocketEventLines(tapMsgObject);
 onBaseTapSocketEventLines(tapMsgObject);
 onBaseTapSocketEventCustom(tapMsgObject);
 onBaseTapSocketEventImages(tapMsgObject,tapMsgObject.animal);
 *
 *
 * THERE IS A TAP SOCKET HANDLER FOR THE CHAT BOX
 * onBaseChatSocketEvent -  DECIDE WHETHER TO ADD AN IMAGE, MP3, OR MESSAGE TO THE CHAT WINDOW
 *                          PERFORM THE APPROPRIATE ACTION IN THE CHAT WINDOW: PREPEND AN IMAGE, PREPEND AN MP3 AND PLAY IT, PREPEND A TEXT MESSAGE
 * @type String
 */
let endpoint = null;
let chatSocketEvent = null;
let chatImageSocketEvent = null;
let chatVideoSocketEvent = null;
let tapSocketEvent = null;
let pathSocketEvent = null;
let presentImageSocketEvent = null;
let presentMediaSocketEvent = null;
let connectSocketEvent = null;
let disconnectSocketEvent = null;
let socket = null;
let masterAlias=null;
let unspecifiedAlias=null;
let audioSyncEnabled=false; // Track if audio sync is enabled (non-master should not auto-advance)
let isApplyingRemoteAudioControl=false; // Prevent feedback loop when applying received audio commands
let videoSyncEnabled=false; // Track if video sync is enabled (non-master should not auto-advance)
let isApplyingRemoteVideoControl=false; // Prevent feedback loop when applying received video commands
let videoControlSocketEvent = null;
// Unique id for this page so we can recognize our own audio/video control broadcasts when the server echoes them back
const mediaControlSenderId = Date.now().toString(36) + Math.random().toString(36).slice(2);
// EPHEMERAL MEDIA UPLOADS state (see the EPHEMERAL MEDIA UPLOADS section at the end of this file)
let mediaUploadMaxBytes = 1024 * 1024 * 1024; // set by the page from MEDIA_UPLOAD_MAX_MB in the server's .env
let mediaUploadMaxLabel = '1GB';
let mediaUploadTypes = { image: ['jpg', 'jpeg', 'png', 'gif', 'webp'], video: ['mp4', 'm4v', 'mov', 'webm'] }; // set by the page from the server's allowlist (tempmedia.js)
const uploadedMedia = new Map();          // generated filename -> { kind, filename, url, status, percent, xhr }
const localUploadFiles = new Map();       // upload token -> File this browser uploaded (used instead of downloading it back)
const pendingUploadRequests = new Map();  // requestId -> { kind, file } waiting for / using an upload slot
//free form path drawing vars
let isDrawing = false;
let points = [];
let currentPath = null;
let currentDrawColor;
//cache common jquery selectors (RIP SVG)
let CANVAS = null; // Canvas element, initialized in initializeSocketHandlers
let chatTextBox = $('#chatClientMessage');
//SOCKET EVENTS RECEIVING///////////////////////////////////////////////////////////////////////////SOCKET EVENTS////////////////////////SOCKET EVENTS//
function initializeSocketHandlers(){
    // Get canvas element (we're canvas-only now)
    CANVAS = document.getElementById('stuffedanimalwarcanvas');
    console.log('Canvas mode initialized');

    //  WHEN A TAP MESSAGE IS RECEIVED FROM THER SERVER
    //  SEND THE OBJECT RECEIVED TO THE APPROPRIATE FUNCTION THAT HANDLES IT,
    //  DEPENDING ON THE TYPE OF ANIMAL SENT BY $('#stuffedanimalwarsvg').click;
    socket.on(chatSocketEvent, function(chatMsgObject){
        onBaseChatSocketEvent(chatMsgObject);
    });
    socket.on(tapSocketEvent, function(tapMsgObject){
        let animal = tapMsgObject.animal; //see htmlwriter.js writeStuffedAnimalWarAnimalDropdown
        switch(animal){
            case "custom":
                onBaseTapSocketEventCustom(tapMsgObject);
                break;
            case "dot":
                onBaseTapSocketEventDots(tapMsgObject);
                break;
            case "line":
                onBaseTapSocketEventLines(tapMsgObject);
                break;
            case "ninjastar":
                onBaseTapSocketEventNinjaStar(tapMsgObject);
                break;
            default:
                onBaseTapSocketEventImages(tapMsgObject);
                break;
        }
    });
    socket.on(pathSocketEvent, function(pathMsgObject){
        // Canvas-only now (RIP SVG path rendering)
        onBasePathSocketEvent(pathMsgObject);
    });
    // Uploaded images/videos arrive as a filename + path; each client downloads its own copy (see EPHEMERAL MEDIA UPLOADS)
    socket.on(chatImageSocketEvent, function(chatImageMsgObject){
        onUploadedMediaBroadcast('image', chatImageMsgObject);
    });
    socket.on(chatVideoSocketEvent, function(chatVideoMsgObject){
        onUploadedMediaBroadcast('video', chatVideoMsgObject);
    });
    // Presentation Alias showed an uploaded image/video to everyone (by generated filename)
    socket.on(presentMediaSocketEvent, function(presentMediaMsgObject){
        onPresentMediaSocketEvent(presentMediaMsgObject);
    });
    // Upload queue: one upload at a time across all rooms
    socket.on('mediauploadqueued', onMediaUploadQueued);
    socket.on('mediauploadgranted', onMediaUploadGranted);
    socket.on('mediauploadrejected', onMediaUploadRejected);
    socket.on('disconnect', onMediaUploadSocketLost);
    socket.on(presentImageSocketEvent, function(presentImageMsgObject){
        console.log("PRESENTER IMAGE UPDATE:" + JSON.stringify(presentImageMsgObject));
        // Canvas-only (RIP SVG presenter)
        $('#stuffedanimalwarcanvas').css('background-image', 'url(' + presentImageMsgObject.CHATCLIENTIMAGE + ')');
        setBackgroundImage(presentImageMsgObject.CHATCLIENTIMAGE);
    });
    socket.on(connectSocketEvent, function(connectMsgObject){
        var span = $("<span/>").text(formatChatServerUserIp(connectMsgObject.CHATSERVERUSER) + " CONNECT - "+ connectMsgObject.CHATSERVERPORT + "/" + connectMsgObject.CHATSERVERENDPOINT +" - Total:" + connectMsgObject.CHATUSERCOUNT);
        span.attr("class", "connectnotification");
        span.prependTo("#messagesdiv");
    });
    socket.on(disconnectSocketEvent, function(disconnectMsgObject){
        var span = $("<span/>").text(formatChatServerUserIp(disconnectMsgObject.CHATSERVERUSER) + " DISCONNECT - "+ disconnectMsgObject.CHATSERVERPORT + "/" + disconnectMsgObject.CHATSERVERENDPOINT +" - Total:" + disconnectMsgObject.CHATUSERCOUNT);
        span.attr("class", "disconnectnotification");
        span.prependTo("#messagesdiv");
    });

    // Audio control sync from masteralias - play for everyone who has audio sync enabled
    socket.on(audioControlSocketEvent, function(audioControlMsgObject){
        let senderUser = audioControlMsgObject.AUDIOCONTROLCLIENTUSER || '';
        let action = audioControlMsgObject.AUDIOCONTROLACTION;
        console.log('AUDIO CONTROL EVENT RECEIVED - sender:', senderUser, 'action:', action);
        updateAudioSyncStatus('RX ' + action.toUpperCase() + ' from:' + senderUser);

        let audioPlayer = document.getElementById('jaemzwaredynamicaudioplayer');
        if(audioControlMsgObject.AUDIOCONTROLSENDERID === mediaControlSenderId) {
            // Our own broadcast echoed back by the server - we already applied it locally.
            return;
        }
        if(audioPlayer) {
            // Set flag to prevent feedback loop (e.g., seek triggers seeked event which would re-broadcast)
            isApplyingRemoteAudioControl = true;

            switch(action) {
                case 'play':
                    // Where the Presentation Alias started from (missing if their page is an older version)
                    let masterTime = audioControlMsgObject.AUDIOCONTROLTIME;
                    // Check if we have the correct song loaded before playing
                    let masterSongUrl = audioControlMsgObject.AUDIOCONTROLSONGURL;
                    let currentSongUrl = $('#jaemzwaredynamicaudiosource').attr('src');

                    if (masterSongUrl && currentSongUrl !== masterSongUrl) {
                        // Wrong song loaded - load the correct one first, then play
                        console.log('AUDIO SYNC: Loading correct song before playing:', masterSongUrl);
                        updateAudioSyncStatus('LOADING: syncing song...');
                        changeAudio(masterSongUrl, false); // Load and play immediately
                        if(masterTime > 0) {
                            cueAudioPosition(audioPlayer, masterTime);
                        }
                    } else {
                        // Catch up if the cued position was missed; small differences aren't worth a seek
                        if(Number.isFinite(masterTime) && Math.abs(audioPlayer.currentTime - masterTime) > 0.25) {
                            cueAudioPosition(audioPlayer, masterTime);
                        }
                        updateAudioSyncStatus('PLAYING: Presentation Alias started');
                        audioPlayer.play().catch(function(err) {
                            updateAudioSyncStatus('BLOCKED: needs interaction');
                            console.log('Autoplay blocked - user interaction required:', err.message);
                        });
                    }
                    break;
                case 'pause':
                    updateAudioSyncStatus('PAUSED: Presentation Alias paused');
                    audioPlayer.pause();
                    break;
                case 'seek':
                    updateAudioSyncStatus('SEEK: ' + Math.floor(audioControlMsgObject.AUDIOCONTROLTIME) + 's');
                    cueAudioPosition(audioPlayer, audioControlMsgObject.AUDIOCONTROLTIME);
                    break;
                case 'speed':
                    updateAudioSyncStatus('SPEED: ' + audioControlMsgObject.AUDIOCONTROLSPEED + 'x');
                    audioPlayer.playbackRate = audioControlMsgObject.AUDIOCONTROLSPEED;
                    break;
                case 'volume':
                    updateAudioSyncStatus('VOLUME: ' + Math.floor(audioControlMsgObject.AUDIOCONTROLVOLUME * 100) + '%');
                    audioPlayer.volume = audioControlMsgObject.AUDIOCONTROLVOLUME;
                    break;
            }

            // Clear flag after a short delay to allow events to settle
            setTimeout(function() {
                isApplyingRemoteAudioControl = false;
            }, 100);

            console.log('AUDIO CONTROL RECEIVED:', action, audioControlMsgObject);
        }
    });

    // Video control sync from masteralias - play for everyone who has video sync enabled
    socket.on(videoControlSocketEvent, function(videoControlMsgObject){
        let senderUser = videoControlMsgObject.VIDEOCONTROLCLIENTUSER || '';
        let action = videoControlMsgObject.VIDEOCONTROLACTION;
        console.log('VIDEO CONTROL EVENT RECEIVED - sender:', senderUser, 'action:', action);
        updateVideoSyncStatus('RX ' + action.toUpperCase() + ' from:' + senderUser);

        let videoPlayer = document.getElementById('jaemzwaredynamicvideoplayer');
        if(videoControlMsgObject.VIDEOCONTROLSENDERID === mediaControlSenderId) {
            // Our own broadcast echoed back by the server - we already applied it locally.
            return;
        }
        // Presentation Alias is controlling an uploaded video: use this client's own downloaded copy,
        // or tell this client (only) that it doesn't have it
        let uploadedFilename = videoControlMsgObject.VIDEOCONTROLMEDIAFILENAME;
        if(uploadedFilename) {
            let uploadedEntry = uploadedMedia.get(uploadedFilename);
            if(!uploadedEntry || uploadedEntry.status !== 'ready') {
                showUnavailableUploadedMediaNotice(uploadedFilename, 'video', uploadedEntry, action);
                return;
            }
            if($('#jaemzwaredynamicvideosource').attr('src') !== uploadedEntry.url) {
                loadUploadedVideo(uploadedEntry, true);
            }
            videoControlMsgObject.VIDEOCONTROLVIDEOURL = uploadedEntry.url;
        }
        if(videoPlayer) {
            // Set flag to prevent feedback loop (e.g., seek triggers seeked event which would re-broadcast)
            isApplyingRemoteVideoControl = true;

            switch(action) {
                case 'play':
                    // Check if we have the correct video loaded before playing
                    let masterVideoUrl = videoControlMsgObject.VIDEOCONTROLVIDEOURL;
                    let currentVideoUrl = $('#jaemzwaredynamicvideosource').attr('src');

                    if (masterVideoUrl && currentVideoUrl !== masterVideoUrl) {
                        // Wrong video loaded - load the correct one first, then play
                        console.log('VIDEO SYNC: Loading correct video before playing:', masterVideoUrl);
                        updateVideoSyncStatus('LOADING: syncing video...');
                        changeVideo(masterVideoUrl, false); // Load and play immediately
                    } else {
                        updateVideoSyncStatus('PLAYING: Presentation Alias started');
                        videoPlayer.play().catch(function(err) {
                            updateVideoSyncStatus('BLOCKED: needs interaction');
                            console.log('Autoplay blocked - user interaction required:', err.message);
                        });
                    }
                    break;
                case 'pause':
                    updateVideoSyncStatus('PAUSED: Presentation Alias paused');
                    videoPlayer.pause();
                    break;
                case 'seek':
                    updateVideoSyncStatus('SEEK: ' + Math.floor(videoControlMsgObject.VIDEOCONTROLTIME) + 's');
                    videoPlayer.currentTime = videoControlMsgObject.VIDEOCONTROLTIME;
                    break;
                case 'speed':
                    updateVideoSyncStatus('SPEED: ' + videoControlMsgObject.VIDEOCONTROLSPEED + 'x');
                    videoPlayer.playbackRate = videoControlMsgObject.VIDEOCONTROLSPEED;
                    break;
                case 'volume':
                    updateVideoSyncStatus('VOLUME: ' + Math.floor(videoControlMsgObject.VIDEOCONTROLVOLUME * 100) + '%');
                    videoPlayer.volume = videoControlMsgObject.VIDEOCONTROLVOLUME;
                    break;
            }

            // Clear flag after a short delay to allow events to settle
            setTimeout(function() {
                isApplyingRemoteVideoControl = false;
            }, 100);

            console.log('VIDEO CONTROL RECEIVED:', action, videoControlMsgObject);
        }
    });
}

function onBaseChatSocketEvent(chatMsgObject){
    let remoteChatClientUser = chatMsgObject.CHATCLIENTUSER;
    let chatServerUser = chatMsgObject.CHATSERVERUSER;
    let chatClientMessage = chatMsgObject.CHATCLIENTMESSAGE;
    let chatServerDate = chatMsgObject.CHATSERVERDATE;
    let serverStamp = "["+chatServerDate+"]"; //ip and time stamp
    
    //smart link - recognize chat links (only at the very beginning of the message), and display them appropriately.
    if(chatClientMessage.indexOf("#CLEARBOARD;")===0) {
        if(remoteChatClientUser.toLowerCase()===masterAlias.toLowerCase())
            clearGameBoard();
    } else if (chatClientMessage.indexOf("#CLEARCHAT;")===0) {
        if(remoteChatClientUser.toLowerCase()===masterAlias.toLowerCase())
            clearChat();
    }
    else if (
        chatClientMessage.toLowerCase().indexOf("http://")===0||
        chatClientMessage.toLowerCase().indexOf("https://")===0
       ){
            if( chatClientMessage.toLowerCase().endsWith(".jpg")    ||
                chatClientMessage.toLowerCase().endsWith(".jpeg")   ||
                chatClientMessage.toLowerCase().endsWith(".gif")    ||
                chatClientMessage.toLowerCase().endsWith(".webp")    ||
                chatClientMessage.toLowerCase().endsWith(".png")  )
            {

                //server date and user
                $("<div>").prependTo("#messagesdiv").attr({
                    class: "right-aligned-container"
                }).append(
                    $("<span>").attr({ class: "remoteChatClientUser" }).text(remoteChatClientUser + "(" + formatChatServerUserIp(chatServerUser) + ")"),
                    $("<span>").attr({ class: "serverdate" }).text(" " + serverStamp) // Add a space for separation
                );

                var img = $("<img/>").attr({
                    src: chatClientMessage,
                    alt: "chat image",
                    class: "photosformthumbnail"
                 });

                img.on("click", function () {
                    // Canvas-only (RIP SVG)
                    $('#stuffedanimalwarcanvas').css('background-image', 'url(' + chatClientMessage + ')');
                    setBackgroundImage(chatClientMessage);
                });

                $("<div>").attr({ class: "chat-image-container" }).append(img).prependTo("#messagesdiv");
            }
            else if((chatClientMessage.toLowerCase().endsWith(".mp3") || chatClientMessage.toLowerCase().endsWith(".flac")) && remoteChatClientUser.toLowerCase()===masterAlias.toLowerCase())
            {
                // Load audio paused so everyone can buffer, then master clicks play to sync start
                changeAudio(chatClientMessage, true);
            }
            else if((chatClientMessage.toLowerCase().endsWith(".mp4") || chatClientMessage.toLowerCase().endsWith(".mov")) && remoteChatClientUser.toLowerCase()===masterAlias.toLowerCase())
            {
                // Load video paused so everyone can buffer, then master clicks play to sync start
                changeVideo(chatClientMessage, true);
            }
            else if(chatClientMessage.toLowerCase().endsWith(".mp3") || chatClientMessage.toLowerCase().endsWith(".flac"))
            {
                // Audio link from non-master user - make it clickable
                //server date and user
                $("<div>").prependTo("#messagesdiv").attr({
                    class: "right-aligned-container"
                }).append(
                    $("<span>").attr({ class: "remoteChatClientUser" }).text(remoteChatClientUser + "(" + formatChatServerUserIp(chatServerUser) + ")"),
                    $("<span>").attr({ class: "serverdate" }).text(" " + serverStamp) // Add a space for separation
                );

                // Create clickable link for audio
                var audioLink = $("<a/>").attr({
                    href: "#",
                    class: "chatclientmessage audio-link"
                }).text(chatClientMessage);

                audioLink.on("click", function(e) {
                    e.preventDefault();
                    changeAudio(chatClientMessage);
                });

                audioLink.prependTo("#messagesdiv");
            }
            else if(chatClientMessage.toLowerCase().endsWith(".mp4") || chatClientMessage.toLowerCase().endsWith(".mov"))
            {
                // Video link from non-master user - make it clickable
                //server date and user
                $("<div>").prependTo("#messagesdiv").attr({
                    class: "right-aligned-container"
                }).append(
                    $("<span>").attr({ class: "remoteChatClientUser" }).text(remoteChatClientUser + "(" + formatChatServerUserIp(chatServerUser) + ")"),
                    $("<span>").attr({ class: "serverdate" }).text(" " + serverStamp) // Add a space for separation
                );

                // Create clickable link for video
                var videoLink = $("<a/>").attr({
                    href: "#",
                    class: "chatclientmessage video-link"
                }).text(chatClientMessage);

                videoLink.on("click", function(e) {
                    e.preventDefault();
                    changeMp4(chatClientMessage);
                });

                videoLink.prependTo("#messagesdiv");
            }
            else{
                //server date and user
                $("<div>").prependTo("#messagesdiv").attr({
                    class: "right-aligned-container"
                }).append(
                    $("<span>").attr({ class: "remoteChatClientUser" }).text(remoteChatClientUser + "(" + formatChatServerUserIp(chatServerUser) + ")"),
                    $("<span>").attr({ class: "serverdate" }).text(" " + serverStamp) // Add a space for separation
                );

                 //chat message
                $("<span>").prependTo("#messagesdiv").attr({
                   class: "chatclientmessage"
                }).text(chatClientMessage);
            }
        }
    else{
        //server date and user
        $("<div>").prependTo("#messagesdiv").attr({
            class: "right-aligned-container"
        }).append(
            $("<span>").attr({ class: "remoteChatClientUser" }).text(remoteChatClientUser + "(" + formatChatServerUserIp(chatServerUser) + ")"),
            $("<span>").attr({ class: "serverdate" }).text(" " + serverStamp) // Add a space for separation
        );

        //chat message
        $("<span>").prependTo("#messagesdiv").attr({
            class: "chatclientmessage"
        }).text(chatClientMessage);
    }
}
//SOCKET EVENTS RECEIVING///////////////////////////////////////////////////////////////////////////SOCKET EVENTS////////////////////////SOCKET EVENTS//

//STUFFED ANIMAL WAR SVG/CANVAS CLICK/TAP AND PATH EVENTS///////////////////////////////////////////////////////////////////////////HTML EVENTS////////////////////////HTML EVENTS//

// Set up event listeners (canvas-only now, RIP SVG)
document.addEventListener('DOMContentLoaded', function() {
    setupCanvasDrawingEvents();
    // Initialize animal preview with the default selected value
    if ($('#animals').length > 0) {
        updateAnimalPreview($('#animals').val());
    }
    // Scroll the picker so the default selection is visible
    const selectedAnimalOption = $('#animalPicker .animal-option.selected');
    if (selectedAnimalOption.length > 0) {
        const picker = $('#animalPicker');
        picker.scrollTop(picker.scrollTop() + selectedAnimalOption.position().top);
    }
});

// CANVAS DRAWING EVENTS
function setupCanvasDrawingEvents() {
    let tempCanvas = null;
    let tempCtx = null;
    let currentDrawLineWidth = 2;

    // Create the temporary overlay canvas for real-time drawing, or re-sync it to the main
    // canvas. Runs at the start of every stroke because the main canvas can change size
    // without a window resize (Hide Controls toggle, vertical resize handle).
    function syncTempCanvas() {
        const canvasRect = CANVAS.getBoundingClientRect();
        const parentRect = CANVAS.parentNode.getBoundingClientRect();
        if (!tempCanvas) {
            tempCanvas = document.createElement('canvas');
            tempCanvas.style.position = 'absolute';
            tempCanvas.style.pointerEvents = 'none';
            tempCanvas.style.zIndex = '10';
            // Make parent relative so absolute positioning works
            CANVAS.parentNode.style.position = 'relative';
            CANVAS.parentNode.appendChild(tempCanvas);
            tempCtx = tempCanvas.getContext('2d');
        }
        // Match internal dimensions (assigning width/height also clears the overlay)
        tempCanvas.width = CANVAS.width;
        tempCanvas.height = CANVAS.height;
        // Match displayed size and position exactly
        tempCanvas.style.top = (canvasRect.top - parentRect.top) + 'px';
        tempCanvas.style.left = (canvasRect.left - parentRect.left) + 'px';
        tempCanvas.style.width = canvasRect.width + 'px';
        tempCanvas.style.height = canvasRect.height + 'px';
    }

    $(CANVAS).on("mousedown", function (e) {
        let colorPickerButton = $("#colorPickerButton");
        let color = "rgb(" + colorPickerButton.attr("data-red") + "," + colorPickerButton.attr("data-green") + "," + colorPickerButton.attr("data-blue") + ")";
        currentDrawLineWidth = parseInt(colorPickerButton.attr("data-line-width")) || 2;
        // Scale coordinates to match canvas internal dimensions vs displayed size
        const canvasRect = CANVAS.getBoundingClientRect();
        const scaleX = CANVAS.width / canvasRect.width;
        const scaleY = CANVAS.height / canvasRect.height;
        const x = e.offsetX * scaleX;
        const y = e.offsetY * scaleY;
        isDrawing = true;
        points = [[x, y]];
        currentDrawColor = color;

        syncTempCanvas();
    });

    $(CANVAS).on("mousemove", function (e) {
        if (!isDrawing) return;
        // Primary button no longer held (released somewhere we didn't hear about it):
        // finish the stroke instead of continuing to draw
        if ((e.buttons & 1) === 0) {
            endMouseStroke();
            return;
        }
        // Scale coordinates to match canvas internal dimensions vs displayed size
        const canvasRect = CANVAS.getBoundingClientRect();
        const scaleX = CANVAS.width / canvasRect.width;
        const scaleY = CANVAS.height / canvasRect.height;
        const x = e.offsetX * scaleX;
        const y = e.offsetY * scaleY;
        points.push([x, y]);

        // Draw on temporary canvas
        if (tempCtx) {
            tempCtx.clearRect(0, 0, tempCanvas.width, tempCanvas.height);
            tempCtx.beginPath();
            tempCtx.moveTo(points[0][0], points[0][1]);
            for (let i = 1; i < points.length; i++) {
                tempCtx.lineTo(points[i][0], points[i][1]);
            }
            tempCtx.strokeStyle = currentDrawColor;
            tempCtx.lineWidth = currentDrawLineWidth;
            tempCtx.stroke();
        }
    });

    // Dragging off the canvas ends the stroke like a mouseup, so the stroke doesn't resume
    // when the mouse comes back over the canvas with the button already released
    $(CANVAS).on("mouseup mouseleave", endMouseStroke);

    function endMouseStroke() {
        if (!isDrawing) return;
        isDrawing = false;

        // Clear temporary canvas
        if (tempCtx) {
            tempCtx.clearRect(0, 0, tempCanvas.width, tempCanvas.height);
        }

        if (points.length === 1) {
            emitTapMessage(points[0][0], points[0][1]);
        } else {
            emitPathMessage();
        }
    }

    // Touch events for canvas
    $(CANVAS).on("touchstart", function (e) {
        if (e.cancelable) {
            e.preventDefault();
        }
        let colorPickerButton = $("#colorPickerButton");
        let color = "rgb(" + colorPickerButton.attr("data-red") + "," + colorPickerButton.attr("data-green") + "," + colorPickerButton.attr("data-blue") + ")";
        currentDrawLineWidth = parseInt(colorPickerButton.attr("data-line-width")) || 2;
        const touch = e.originalEvent.touches[0] || e.originalEvent.changedTouches[0];
        const canvasRect = CANVAS.getBoundingClientRect();
        // Scale coordinates to match canvas internal dimensions vs displayed size
        const scaleX = CANVAS.width / canvasRect.width;
        const scaleY = CANVAS.height / canvasRect.height;
        const x = (touch.clientX - canvasRect.left) * scaleX;
        const y = (touch.clientY - canvasRect.top) * scaleY;

        isDrawing = true;
        points = [[x, y]];
        currentDrawColor = color;

        syncTempCanvas();
    });

    $(CANVAS).on("touchmove", function (e) {
        e.preventDefault();
        if (!isDrawing) return;
        const touch = e.originalEvent.touches[0] || e.originalEvent.changedTouches[0];
        const canvasRect = CANVAS.getBoundingClientRect();
        // Scale coordinates to match canvas internal dimensions vs displayed size
        const scaleX = CANVAS.width / canvasRect.width;
        const scaleY = CANVAS.height / canvasRect.height;
        const x = (touch.clientX - canvasRect.left) * scaleX;
        const y = (touch.clientY - canvasRect.top) * scaleY;
        points.push([x, y]);

        if (tempCtx) {
            tempCtx.clearRect(0, 0, tempCanvas.width, tempCanvas.height);
            tempCtx.beginPath();
            tempCtx.moveTo(points[0][0], points[0][1]);
            for (let i = 1; i < points.length; i++) {
                tempCtx.lineTo(points[i][0], points[i][1]);
            }
            tempCtx.strokeStyle = currentDrawColor;
            tempCtx.lineWidth = currentDrawLineWidth;
            tempCtx.stroke();
        }
    });

    $(CANVAS).on("touchend", function (e) {
        e.preventDefault();
        if (!isDrawing) return;
        isDrawing = false;

        if (tempCtx) {
            tempCtx.clearRect(0, 0, tempCanvas.width, tempCanvas.height);
        }

        const isActualTap = points.length > 1 && points.every(point =>
            point[0] === points[0][0] && point[1] === points[0][1]
        );

        if (points.length === 1 || isActualTap) {
            emitTapMessage(points[0][0], points[0][1]);
        } else {
            emitPathMessage();
        }
    });
}
//^^^STUFFED ANIMAL WAR CANVAS CLICK/TAP AND PATH EVENTS (RIP SVG)^^^//////////////////////////////////////////////////////////////////

$('#chatClientAutoResponder').change(function(){
    //GET THE MESSAGE FROM THE AUTORESPONDER
    let chatAutoResponderMessage = $('#chatClientAutoResponder option:selected').text();

    //SEND IT TO A FUNCTION THAT WILL ASSEMBLE A JSON BLOB, AND SEND IT TO THE SERVER, WHO WILL SEND IT TO EVERYONE ELSE
    emitChatMessage(chatAutoResponderMessage);
});
$('#selectsongs').change(function(){
    let songToPlay = $('#selectsongs option:selected').attr("value");
    let chatClientUser = $("#chatClientUser").val();

    if(chatClientUser.toLowerCase()===masterAlias.toLowerCase()){
        // If the song path is relative (doesn't start with http), prepend server origin
        let songUrl = songToPlay;
        if (!songToPlay.toLowerCase().startsWith('http://') && !songToPlay.toLowerCase().startsWith('https://')) {
            songUrl = window.location.origin + '/' + songToPlay.replace(/^\/+/, '');
        }
        emitChatMessage(songUrl);
    }
    else{
        changeAudio(songToPlay);
    }
});
//PHOTO/VIDEO UPLOAD FORM SUBMISSION (one form for both; the kind comes from the file)
$('#mediaFileInput').on('change', function(e) {
    const file = e.target.files[0];
    document.getElementById('mediaFileName').textContent = file ? file.name : 'No file selected';
});

$('#mediaUploadForm').on('submit', function (e) {
    e.preventDefault();
    const file = e.target.elements.media.files[0];
    if (!file) {
        alert('Please select a file.');
        return;
    }
    const kind = mediaUploadKindOf(file);
    if (!kind) {
        alert(mediaUploadTypeProblem(null, file));
        return;
    }
    const typeProblem = mediaUploadTypeProblem(kind, file);
    if (typeProblem) {
        alert(typeProblem);
        return;
    }
    if (file.size > mediaUploadMaxBytes) {
        alert('File size must be ' + mediaUploadMaxLabel + ' or less.');
        return;
    }
    startMediaUpload(kind, file);
});
//VIDEO PLAYER HTML EVENTS
// When a video ends, stop it and rewind to the start instead of playing the next one
$('#jaemzwaredynamicvideoplayer').bind("ended", function(){
    this.pause();
    this.currentTime = 0;
});
//AUDIO PLAYER HTML EVENTS
$('#jaemzwaredynamicaudioplayer').bind("ended", function(){
    let currentFile = $(this).children(":first").attr('src');

    PlayNextTrack(currentFile);
});
$('#nextaudiotrack').click(function(){
    let currentFile = $('#selectsongs option:selected').attr("value");
    PlayNextTrack(currentFile);
});
// SECONDS PRECISION - jump to a second, to a tenth (0 to the track length), in the current track. A playing track
// keeps playing and a paused one stays paused. The 'seeked' event handles broadcasting.
let lastValidSeekSeconds = '00';
let seekWarmer = null;      // hidden, muted, never played: loads the target spot ahead of the seek
let seekWarmTimer = null;   // debounce while typing
let pendingSeekTimer = null; // waiting for the target spot to load

// Length of the current track rounded down to a tenth of a second, or null if the length isn't known (yet)
function getMaxSeekSeconds() {
    let audioPlayer = document.getElementById('jaemzwaredynamicaudioplayer');
    return audioPlayer && Number.isFinite(audioPlayer.duration) ? Math.floor(audioPlayer.duration * 10) / 10 : null;
}
function updateSeekSecondsRange() {
    let max = getMaxSeekSeconds();
    $('#seekseconds-label').text(max === null ? 'seconds' : '0-' + Math.floor(max) + ' seconds');
    if(max !== null && parseFloat($('#seekseconds').val()) > max) {
        $('#seekseconds').val('00');
        lastValidSeekSeconds = '00';
    }
}
function isAudioBufferedAt(audioPlayer, time) {
    for(let i = 0; i < audioPlayer.buffered.length; i++) {
        if(audioPlayer.buffered.start(i) <= time &&
            audioPlayer.buffered.end(i) >= Math.min(time + 1, audioPlayer.duration - 0.1)) {
            return true;
        }
    }
    return false;
}
// Load the audio around a position in the hidden player, so the browser already has it when the
// real player seeks there
function warmSeekPosition(audioPlayer, time) {
    if(!audioPlayer.currentSrc || isAudioBufferedAt(audioPlayer, time)) {
        return;
    }
    if(!seekWarmer) {
        seekWarmer = new Audio();
        seekWarmer.muted = true;
        seekWarmer.preload = 'auto';
    }
    if(seekWarmer.src !== audioPlayer.currentSrc) {
        seekWarmer.src = audioPlayer.currentSrc;
    }
    if(Math.abs(seekWarmer.currentTime - time) > 0.05) {
        seekWarmer.currentTime = time;
    }
}
function cancelPendingSeek() {
    clearInterval(pendingSeekTimer);
    clearTimeout(seekWarmTimer);
}
// Seek a playing track without a silent gap: it keeps playing where it is until the target spot
// has loaded, then jumps. Gives up waiting after 800ms and seeks anyway.
function seekAudioSmoothly(audioPlayer, time) {
    cancelPendingSeek();
    if(audioPlayer.paused || isAudioBufferedAt(audioPlayer, time)) {
        audioPlayer.currentTime = time;
        return;
    }
    warmSeekPosition(audioPlayer, time);
    let giveUpAt = Date.now() + 800;
    pendingSeekTimer = setInterval(function() {
        let warmed = seekWarmer && !seekWarmer.seeking && seekWarmer.readyState >= 3 &&
            Math.abs(seekWarmer.currentTime - time) <= 0.05;
        if(warmed || audioPlayer.paused || Date.now() >= giveUpAt) {
            clearInterval(pendingSeekTimer);
            audioPlayer.currentTime = time;
        }
    }, 25);
}
$('#jaemzwaredynamicaudioplayer').on('loadedmetadata durationchange emptied', updateSeekSecondsRange);
$('#jaemzwaredynamicaudioplayer').on('emptied', cancelPendingSeek); // track changed: drop the old seek
// Current position in the track to a tenth of a second, shown under the range label.
// 'timeupdate' only fires about 4 times a second, so refresh every screen frame while playing.
let currentSecondsFrame = null;
function showCurrentSeconds() {
    let audioPlayer = document.getElementById('jaemzwaredynamicaudioplayer');
    let label = document.getElementById('currentseconds-label');
    if(!audioPlayer || !label) {
        return;
    }
    // Round down, so it never shows a tenth that hasn't been reached yet
    let text = (Math.floor(audioPlayer.currentTime * 10) / 10).toFixed(1);
    if(label.textContent !== text) {
        label.textContent = text;
    }
    cancelAnimationFrame(currentSecondsFrame);
    if(!audioPlayer.paused) {
        currentSecondsFrame = requestAnimationFrame(showCurrentSeconds);
    }
}
$('#jaemzwaredynamicaudioplayer').on('play pause timeupdate seeked loadedmetadata emptied', showCurrentSeconds);
updateSeekSecondsRange(); // in case the length was known before these handlers were attached

$('#seekseconds').on('input', function(){
    // Digits with at most one decimal point and one digit after it (some keypads type a comma)
    let cleaned = this.value.replace(/,/g, '.').replace(/[^0-9.]/g, '');
    let secondsText = cleaned.match(/^[0-9]*(\.[0-9]?)?/)[0];
    let max = getMaxSeekSeconds();
    if(max !== null && parseFloat(secondsText) > max) {
        secondsText = lastValidSeekSeconds; // past the track length is refused, keeping what was there before
    }
    lastValidSeekSeconds = secondsText;
    if(this.value !== secondsText) {
        this.value = secondsText;
    }
    // Start loading the target spot as soon as typing settles, before the button is pressed
    clearTimeout(seekWarmTimer);
    let seconds = parseFloat(secondsText);
    if(!isNaN(seconds) && max !== null) {
        seekWarmTimer = setTimeout(function() {
            warmSeekPosition(document.getElementById('jaemzwaredynamicaudioplayer'), seconds);
        }, 250);
    }
}).on('focus', function(){
    this.select(); // so typing replaces the current value
}).on('blur', function(){
    if(isNaN(parseFloat(this.value))) { // empty, or just a decimal point
        this.value = '00';
        lastValidSeekSeconds = '00';
    }
}).on('keydown', function(event){
    if(event.key === 'Enter') {
        event.preventDefault(); // Enter would otherwise submit the form and reload the page
        $('#seekaudiobutton').click();
    }
});
$('#seekaudiobutton').click(function(){
    let audioPlayer = document.getElementById('jaemzwaredynamicaudioplayer');
    let seconds = parseFloat($('#seekseconds').val()) || 0;
    if(!audioPlayer) {
        return;
    }
    // At the end of the track: pause there. Stop just short of the exact end, because
    // reaching it can fire 'ended' (here and on synced clients), which skips to the next track.
    if(seconds >= audioPlayer.duration) {
        cancelPendingSeek();
        audioPlayer.pause();
        audioPlayer.currentTime = Math.max(0, audioPlayer.duration - 0.1);
        return;
    }
    seekAudioSmoothly(audioPlayer, seconds);
});
// CUED POSITION - a browser that hasn't loaded the song yet (common before its first play) can drop a
// seek, so remember the position and retry as the song loads, until the seek completes.
let pendingAudioCue = null; // { songUrl, time }
function cueAudioPosition(audioPlayer, time) {
    pendingAudioCue = { songUrl: $('#jaemzwaredynamicaudiosource').attr('src'), time: time };
    audioPlayer.preload = 'auto'; // load enough to be able to seek while paused
    audioPlayer.currentTime = time;
}
function retryAudioCue() {
    if(!pendingAudioCue || this.seeking) {
        return;
    }
    // Song changed, or already in position: nothing left to do
    if(pendingAudioCue.songUrl !== $('#jaemzwaredynamicaudiosource').attr('src') ||
        Math.abs(this.currentTime - pendingAudioCue.time) <= 0.05) {
        pendingAudioCue = null;
        return;
    }
    this.currentTime = pendingAudioCue.time;
}
$('#jaemzwaredynamicaudioplayer').on('loadedmetadata loadeddata canplay playing', retryAudioCue);
// ENABLE AUDIO SYNC - unlock audio playback for browser autoplay policy
$('#enableaudiosync').click(function(){
    let audioPlayer = document.getElementById('jaemzwaredynamicaudioplayer');
    if(audioPlayer) {
        // Save current volume/mute, mute, play briefly, pause, restore - completely silent unlock.
        // iOS Safari ignores JS volume changes entirely, so muted is required there regardless.
        let savedVolume = audioPlayer.volume;
        let savedMuted = audioPlayer.muted;
        // Keep any position already cued by the Presentation Alias
        let savedSongUrl = $('#jaemzwaredynamicaudiosource').attr('src');
        let savedTime = pendingAudioCue && pendingAudioCue.songUrl === savedSongUrl ? pendingAudioCue.time : audioPlayer.currentTime;
        audioPlayer.muted = true;
        audioPlayer.volume = 0;
        audioPlayer.play().then(function() {
            audioPlayer.pause();
            // Safari/WebKit can keep draining already-buffered audio out of the native decode
            // pipeline for a bit after pause() even though paused/currentTime report correctly
            // (Chrome doesn't have this). load() tears down and reinitializes that pipeline,
            // which actually stops the output; it also resets currentTime to 0 as a side effect,
            // so put the cued position back afterwards.
            audioPlayer.load();
            if(savedTime > 0 && savedSongUrl === $('#jaemzwaredynamicaudiosource').attr('src')) {
                cueAudioPosition(audioPlayer, savedTime);
            }
            audioPlayer.volume = savedVolume;
            audioPlayer.muted = savedMuted;
            audioSyncEnabled = true; // Mark sync as enabled - non-master won't auto-advance
            updateAudioSyncStatus('READY: audio sync enabled');
            $('#enableaudiosync').text('Audio Sync Enabled').attr('disabled', true).addClass('disabled-button');
        }).catch(function(err) {
            audioPlayer.volume = savedVolume;
            audioPlayer.muted = savedMuted;
            updateAudioSyncStatus('FAILED: ' + err.message);
            console.log('Failed to enable audio sync:', err.message);
        });
    }
});
// AUDIO CONTROL SYNC - broadcast masteralias audio controls to all clients
$('#jaemzwaredynamicaudioplayer').on('play', function(){
    // Presentation alias plays immediately and broadcasts; other clients follow.
    // The position lets a client that missed the cue start from the right spot.
    emitAudioControl('play', { AUDIOCONTROLTIME: this.currentTime });
});
$('#jaemzwaredynamicaudioplayer').on('pause', function(){
    emitAudioControl('pause', {});
});
$('#jaemzwaredynamicaudioplayer').on('seeked', function(){
    if(pendingAudioCue) {
        pendingAudioCue = null; // a cued position finished applying: not a new seek, so don't broadcast it
        return;
    }
    emitAudioControl('seek', { AUDIOCONTROLTIME: this.currentTime });
});
$('#jaemzwaredynamicaudioplayer').on('ratechange', function(){
    emitAudioControl('speed', { AUDIOCONTROLSPEED: this.playbackRate });
});
$('#jaemzwaredynamicaudioplayer').on('volumechange', function(){
    emitAudioControl('volume', { AUDIOCONTROLVOLUME: this.volume });
});
// ENABLE VIDEO SYNC - unlock video playback for browser autoplay policy
$('#enablevideosync').click(function(){
    let videoPlayer = document.getElementById('jaemzwaredynamicvideoplayer');
    if(videoPlayer) {
        // Save current volume, mute, play briefly, pause, restore volume - completely silent unlock
        let savedVolume = videoPlayer.volume;
        videoPlayer.volume = 0;
        videoPlayer.play().then(function() {
            videoPlayer.pause();
            videoPlayer.currentTime = 0;
            videoPlayer.volume = savedVolume;
            videoSyncEnabled = true; // Mark sync as enabled - non-master won't auto-advance
            updateVideoSyncStatus('READY: video sync enabled');
            $('#enablevideosync').text('Video Sync Enabled').attr('disabled', true).addClass('disabled-button');
        }).catch(function(err) {
            videoPlayer.volume = savedVolume;
            updateVideoSyncStatus('FAILED: ' + err.message);
            console.log('Failed to enable video sync:', err.message);
        });
    }
});
// VIDEO CONTROL SYNC - broadcast masteralias video controls to all clients
$('#jaemzwaredynamicvideoplayer').on('play', function(){
    // Presentation alias plays immediately and broadcasts; other clients follow.
    emitVideoControl('play', {});
});
$('#jaemzwaredynamicvideoplayer').on('pause', function(){
    emitVideoControl('pause', {});
});
$('#jaemzwaredynamicvideoplayer').on('seeked', function(){
    emitVideoControl('seek', { VIDEOCONTROLTIME: this.currentTime });
});
$('#jaemzwaredynamicvideoplayer').on('ratechange', function(){
    emitVideoControl('speed', { VIDEOCONTROLSPEED: this.playbackRate });
});
$('#jaemzwaredynamicvideoplayer').on('volumechange', function(){
    emitVideoControl('volume', { VIDEOCONTROLVOLUME: this.volume });
});
$('#selectvideos').change(function(){
    let videoOption = $('#selectvideos option:selected');
    let videoToPlay = videoOption.attr("value");

    // Uploaded video: play this browser's copy; Presentation Alias shares it by filename
    let uploadedFilename = videoOption.attr('data-mediafilename');
    if(uploadedFilename){
        let uploadedEntry = uploadedMedia.get(uploadedFilename);
        if(!uploadedEntry || uploadedEntry.status !== 'ready'){
            showUnavailableUploadedMediaNotice(uploadedFilename, 'video', uploadedEntry);
            return;
        }
        if(isPresentationAlias()){
            emitPresentMedia('video', uploadedFilename);
        }
        loadUploadedVideo(uploadedEntry, false);
        return;
    }
    let poster = videoOption.attr("poster");
    changeMp4(videoToPlay,poster);
    let chatClientUser = $("#chatClientUser").val();

    // Don't broadcast local camera streams to other users
    if(chatClientUser.toLowerCase()===masterAlias.toLowerCase() && !videoToPlay.startsWith('camera://')){
        // If the video path is relative (doesn't start with http), prepend server origin
        let videoUrl = videoToPlay;
        if (!videoToPlay.toLowerCase().startsWith('http://') && !videoToPlay.toLowerCase().startsWith('https://')) {
            videoUrl = window.location.origin + '/' + videoToPlay.replace(/^\/+/, '');
        }
        emitChatMessage(videoUrl);
    }
});
chatTextBox.keypress(function (event) {
    if (event.which === 13) {
        emitChatMessage(chatTextBox.val());
        chatTextBox.val('');
        return false; 
    }
});
$('#sendchatbutton').click(function () {
        emitChatMessage(chatTextBox.val());
        chatTextBox.val('');
});
$('.photosformthumbnail').on("click", function() {
    // Use the full-size image, not the (possibly 200px) thumbnail src
    let imageSrc = $(this).attr('data-fullsize') || $(this).attr('src');

    // Canvas-only (RIP SVG)
    let drawSurface = $('#stuffedanimalwarcanvas');
    drawSurface.css('background-image', 'url(' + imageSrc + ')');
    setBackgroundImage(imageSrc);

    // Set the background image for everyone
    let chatClientUser = $("#chatClientUser").val();
    if(chatClientUser.toLowerCase()===masterAlias.toLowerCase()){
        emitPresentImage(imageSrc);
    }

    // Scroll to the drawing surface element
    $('html, body').animate({
        scrollTop: drawSurface.offset().top
    }, 500); // 500ms animation duration
});
$('#clearboardbutton').on("click", function() {
    clearGameBoard();
    let chatClientUser = $("#chatClientUser").val();
    if(chatClientUser.toLowerCase()===masterAlias.toLowerCase()) {
        emitChatMessage("#CLEARBOARD;");
    }
});
$('#animals').on('change', function() {
    if ($(this).val() === "custom") {
        $('#imagepathtextbox').show();
        $('#colorPickerButton').hide();
    } else {
        $('#imagepathtextbox').hide();
        $('#colorPickerButton').show();
    }
    if ($(this).val() === "line") {
        //RESET OLD POINT LINE VALUES
        oldPointForLineToolX = null;
        oldPointForLineToolY = null;
    }
    // Update preview image
    updateAnimalPreview($(this).val());
    // Keep the scrollable picker highlight in sync
    $('#animalPicker .animal-option').removeClass('selected')
        .filter(function() { return $(this).attr('data-value') === $('#animals').val(); }).addClass('selected');
});
$('#animalPicker').on('click', '.animal-option', function() {
    $('#animals').val($(this).attr('data-value')).trigger('change');
});
$('#clearchatbutton').on("click", function() {
    clearChat();
    let chatClientUser = $("#chatClientUser").val();
    if(chatClientUser.toLowerCase()===masterAlias.toLowerCase()) {
        emitChatMessage("#CLEARCHAT;");
    }
});

function clearChat(){
    $('#messagesdiv').empty();
    releaseUploadedMediaOnClearChat();
}

function updateAnimalPreview(value) {
    const previewContent = $('#animalPreviewContent');

    if (!value) {
        value = 'dot'; // Default to bullet if no value
    }

    if (value === 'dot') {
        // Show a bullet point
        previewContent.html('•').css({
            'font-size': '20px',
            'background': 'none',
            'color': '#1a1a2e'
        });
    } else if (value === 'line') {
        // Show a line symbol
        previewContent.html('─').css({
            'font-size': '20px',
            'background': 'none',
            'color': '#1a1a2e'
        });
    } else if (value === 'ninjastar') {
        // Show a ninja star symbol
        previewContent.html('✦').css({
            'font-size': '18px',
            'background': 'none',
            'color': '#1a1a2e'
        });
    } else if (value === 'custom') {
        // Show custom text
        previewContent.html('?').css({
            'font-size': '18px',
            'font-weight': 'bold',
            'background': 'none',
            'color': '#1a1a2e'
        });
    } else {
        // Show the actual image (for custom animals with image URLs)
        previewContent.css('background', 'none').html('<img src="' + value + '" style="max-width: 100%; max-height: 100%; object-fit: contain;" onerror="this.style.display=\'none\'; this.parentElement.innerHTML=\'<span style=\\\'font-size: 16px; color: #1a1a2e;\\\'>🦁</span>\';" />');
    }
}

function emitChatMessage(messageString){
    //get the user alias
    let chatClientUser = $('#chatClientUser').val();
    if(chatClientUser===""){
        chatClientUser = unspecifiedAlias;
    }

    //CONSTRUCT THE MESSAGE TO EMIT IN JSON, WITH THE USERNAME INCLUDED
    let chatMessageObject = {
              CHATCLIENTMESSAGE:messageString,
              CHATCLIENTUSER: chatClientUser
          };  

    //send the message
    socket.emit(chatSocketEvent,chatMessageObject);
}

function emitTapMessage(xcoord,ycoord) {
    let animalOrShapeDropdownOption = $('#animals option:selected');
    let colorPickerButton = $("#colorPickerButton");
    let chatClientUser = $('#chatClientUser').val();
    if(chatClientUser===""){
        chatClientUser = unspecifiedAlias;
    }
    let tapMsgObject = {
        x:xcoord,
        y:ycoord,
        animal:animalOrShapeDropdownOption.val(),
        animalName:animalOrShapeDropdownOption.text(),
        customimage:$('#imagepathtextbox').val(),
        movement:$("input[name='sawmove']:checked").val(),
        red:colorPickerButton.attr("data-red"),
        green:colorPickerButton.attr("data-green"),
        blue:colorPickerButton.attr("data-blue"),
        lineWidth:parseInt(colorPickerButton.attr("data-line-width")) || 5,
        speed:getSpeed(),
        amplitude:parseInt($('#amplitudeSlider').val()) || 50,
        CHATCLIENTUSER: chatClientUser
    };

    socket.emit(tapSocketEvent,tapMsgObject);
}

function emitPathMessage() {
    let colorPickerButton = $("#colorPickerButton");
    let chatClientUser = $('#chatClientUser').val();
    if(chatClientUser===""){
        chatClientUser = unspecifiedAlias;
    }
    // Create the path message object
    const pathMsgObject = {
        id: `path-${Date.now()}`, // Unique ID for the path
        points: points, // Array of points
        red:colorPickerButton.attr("data-red"),
        green:colorPickerButton.attr("data-green"),
        blue:colorPickerButton.attr("data-blue"),
        width: parseInt(colorPickerButton.attr("data-line-width")) || 2, // Stroke width from slider
        CHATCLIENTUSER: chatClientUser
    };

    // Emit the path to the server
    socket.emit(pathSocketEvent, pathMsgObject);
}

function emitPresentImage(imageSrc) {
    let chatClientUser = $('#chatClientUser').val();
    let presentImageObject = {
        CHATCLIENTIMAGE:imageSrc,
        CHATCLIENTUSER:chatClientUser
    };
    socket.emit(presentImageSocketEvent, presentImageObject);
}

function emitAudioControl(action, data) {
    // Don't re-broadcast if we're applying a received command (prevents feedback loop)
    if(isApplyingRemoteAudioControl) {
        return;
    }
    let chatClientUser = $('#chatClientUser').val();
    // Only masteralias can broadcast audio controls (case-insensitive)
    if(chatClientUser.toLowerCase() !== masterAlias.toLowerCase()) {
        return;
    }
    // Show master what they're broadcasting
    updateAudioSyncStatus('TX ' + action.toUpperCase());

    // For play action, include the current song URL so clients can verify/load correct song
    let audioControlObject = {
        AUDIOCONTROLACTION: action,
        AUDIOCONTROLCLIENTUSER: chatClientUser,
        AUDIOCONTROLSENDERID: mediaControlSenderId,
        ...data
    };

    if (action === 'play') {
        let currentSongUrl = $('#jaemzwaredynamicaudiosource').attr('src');
        audioControlObject.AUDIOCONTROLSONGURL = currentSongUrl;
    }

    socket.emit(audioControlSocketEvent, audioControlObject);
}

function emitVideoControl(action, data) {
    // Don't re-broadcast if we're applying a received command (prevents feedback loop)
    if(isApplyingRemoteVideoControl) {
        return;
    }
    let chatClientUser = $('#chatClientUser').val();
    // Only masteralias can broadcast video controls (case-insensitive)
    if(chatClientUser.toLowerCase() !== masterAlias.toLowerCase()) {
        return;
    }
    // Show master what they're broadcasting
    updateVideoSyncStatus('TX ' + action.toUpperCase());

    // For play action, include the current video URL so clients can verify/load correct video
    let videoControlObject = {
        VIDEOCONTROLACTION: action,
        VIDEOCONTROLCLIENTUSER: chatClientUser,
        VIDEOCONTROLSENDERID: mediaControlSenderId,
        ...data
    };

    let currentVideoUrl = $('#jaemzwaredynamicvideosource').attr('src');
    let uploadedFilename = uploadedMediaFilenameForUrl(currentVideoUrl);
    if (uploadedFilename) {
        // Uploaded video: send its generated filename (blob URLs only exist in this browser),
        // on every action so clients without it are told
        videoControlObject.VIDEOCONTROLMEDIAFILENAME = uploadedFilename;
    } else if (action === 'play') {
        videoControlObject.VIDEOCONTROLVIDEOURL = currentVideoUrl;
    }

    socket.emit(videoControlSocketEvent, videoControlObject);
}

function formatChatServerUserIp(chatServerUser) {
    return chatServerUser.replace(/[^a-zA-Z0-9]/g, '');
}

//VOICE CHAT - WEBRTC///////////////////////////////////////////////////////////////////////////VOICE CHAT////////////////////////VOICE CHAT//
// Voice chat state
let localStream = null;
let peerConnections = {};
let isMicEnabled = false;
let isCameraEnabled = false;
let localCameraStream = null;
// Load saved camera preference from localStorage
let selectedCameraDeviceId = null;
try {
    const savedDeviceId = localStorage.getItem('selectedCameraDeviceId');
    if (savedDeviceId) {
        selectedCameraDeviceId = savedDeviceId;
        console.log('📷 Loaded saved camera preference from localStorage:', savedDeviceId);
    }
} catch (error) {
    console.warn('Could not load camera preference from localStorage:', error);
}
let remoteCameraStreams = {}; // Store remote camera streams by peer ID
let isVoiceChatMuted = true; // Start muted by default
let connectedPeers = new Set();
let pendingIceCandidates = {}; // Store ICE candidates that arrive before remote description
let lastPeerCount = 0; // Track peer count for notification sound

// ICE server configuration (STUN + TURN servers for NAT traversal)
const iceServers = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        // OpenRelay free TURN servers (provided by Metered.ca)
        {
            urls: 'turn:openrelay.metered.ca:80',
            username: 'openrelayproject',
            credential: 'openrelayproject'
        },
        {
            urls: 'turn:openrelay.metered.ca:443',
            username: 'openrelayproject',
            credential: 'openrelayproject'
        },
        {
            urls: 'turn:openrelay.metered.ca:443?transport=tcp',
            username: 'openrelayproject',
            credential: 'openrelayproject'
        }
    ]
};

// Initialize voice chat event listeners
document.addEventListener('DOMContentLoaded', function() {
    const micButton = document.getElementById('micToggleButton');
    const acceptMicChatCheckbox = document.getElementById('acceptMicChatCheckbox');
    const cameraButton = document.getElementById('cameraToggleButton');
    const cameraSwitchButton = document.getElementById('cameraSwitchButton');
    const acceptCameraCheckbox = document.getElementById('acceptCameraCheckbox');
    const cameraSelector = document.getElementById('cameraSelector');

    if (micButton) {
        micButton.addEventListener('click', toggleMicrophone);
    }

    if (acceptMicChatCheckbox) {
        acceptMicChatCheckbox.addEventListener('change', handleAcceptMicChatChange);
    }

    if (cameraButton) {
        cameraButton.addEventListener('click', toggleCamera);
    }

    if (cameraSwitchButton) {
        cameraSwitchButton.addEventListener('click', switchCamera);
    }

    if (acceptCameraCheckbox) {
        acceptCameraCheckbox.addEventListener('change', handleAcceptCameraChange);
    }

    if (cameraSelector) {
        cameraSelector.addEventListener('change', handleCameraChange);
        // Populate camera devices
        populateCameraDevices();
    }

    // Set up WebRTC socket listeners
    initializeVoiceChatSocketHandlers();

    // Refresh peers button
    const refreshPeersButton = document.getElementById('refreshPeersButton');
    if (refreshPeersButton) {
        refreshPeersButton.addEventListener('click', async function() {
            console.log('🔄 Refreshing peer connections...');

            // Update button state
            const originalHTML = refreshPeersButton.innerHTML;
            refreshPeersButton.innerHTML = '⏳ Refreshing...';
            refreshPeersButton.disabled = true;

            // Clean up all existing peer connections
            Object.keys(peerConnections).forEach(peerId => {
                const pc = peerConnections[peerId];
                if (pc) {
                    console.log('   Closing connection to peer:', peerId);
                    pc.close();
                }

                // Remove video element
                const videoWrapper = document.getElementById('remoteVideoWrapper_' + peerId);
                if (videoWrapper) {
                    videoWrapper.remove();
                }

                // Remove audio element
                const audioElement = document.getElementById('remoteAudio_' + peerId);
                if (audioElement) {
                    audioElement.remove();
                }
            });

            // Clear all peer connection data
            peerConnections = {};
            remoteCameraStreams = {};
            connectedPeers.clear();

            // Update UI
            updatePeerCount();

            console.log('✅ Cleared all peer connections');

            // Wait a moment, then re-broadcast if we have mic or camera enabled
            setTimeout(async () => {
                if (isMicEnabled && localStream) {
                    console.log('📢 Re-broadcasting audio offer to room');
                    await createOfferForNewPeer();
                } else if (isCameraEnabled && localCameraStream) {
                    console.log('📢 Re-broadcasting camera offer to room');
                    await createOfferForNewPeer();
                } else {
                    console.log('⚠️ No mic or camera enabled - cannot re-establish connections');
                }

                console.log('🔄 Peer refresh complete');

                // Re-enable button
                setTimeout(() => {
                    refreshPeersButton.innerHTML = originalHTML;
                    refreshPeersButton.disabled = false;
                }, 1500);
            }, 500);
        });
    }

    // Test speakers button
    const testSpeakersButton = document.getElementById('testSpeakersButton');
    if (testSpeakersButton) {
        testSpeakersButton.addEventListener('click', function() {
            console.log('🔊 Testing speakers with 440Hz tone...');
            const audioContext = new (window.AudioContext || window.webkitAudioContext)();
            const oscillator = audioContext.createOscillator();
            const gainNode = audioContext.createGain();

            oscillator.connect(gainNode);
            gainNode.connect(audioContext.destination);

            oscillator.frequency.value = 440; // A4 note
            oscillator.type = 'sine';

            // Fade in/out to avoid clicks
            const now = audioContext.currentTime;
            gainNode.gain.setValueAtTime(0, now);
            gainNode.gain.linearRampToValueAtTime(0.3, now + 0.1);
            gainNode.gain.linearRampToValueAtTime(0, now + 1.0);

            oscillator.start(now);
            oscillator.stop(now + 1.0);

            // Close the audio context after the tone finishes to free resources
            setTimeout(() => {
                audioContext.close();
            }, 1100);

            const statusText = document.getElementById('voiceChatStatus');
            if (statusText) {
                statusText.textContent = 'Playing test tone...';
                statusText.style.color = '#17a2b8';
                setTimeout(() => {
                    if (!isMicEnabled) {
                        statusText.textContent = 'Voice chat ready';
                        statusText.style.color = '#999';
                    }
                }, 1000);
            }

            console.log('✅ If you heard a beep, your speakers work!');
        });
    }
});

function initializeVoiceChatSocketHandlers() {
    // Listen for new user connections - initiate offer if we have mic enabled
    socket.on(connectSocketEvent, function(connectMsgObject) {
        console.log('User connected, mic enabled:', isMicEnabled);
        // If our mic is enabled, create an offer to the new user
        if (isMicEnabled && localStream) {
            // Small delay to ensure the new user is ready
            setTimeout(() => {
                createOfferForNewPeer();
            }, 500);
        }
    });

    // Listen for voice offers from other peers
    socket.on(voiceOfferSocketEvent, async function(data) {
        console.log('📨 Received voice offer from:', data.from);

        // Don't process our own offers
        if (data.from === socket.id) {
            console.log('Ignoring own offer');
            return;
        }

        // Check if we already have a connection with this peer
        let peerConnection = peerConnections[data.from];
        let isRenegotiation = false;

        if (peerConnection) {
            const state = peerConnection.connectionState;
            const signalingState = peerConnection.signalingState;

            // If connection is stable, this might be a renegotiation (e.g., peer added their mic)
            if (state === 'connected' && signalingState === 'stable') {
                console.log('Accepting renegotiation offer from', data.from);
                isRenegotiation = true;
            }
            // If already negotiating, use tie-breaker to avoid glare
            else if (signalingState !== 'stable') {
                console.log('Already negotiating with', data.from, '- using tie-breaker');

                // Use socket IDs as tie-breaker: "polite" peer (lower ID) accepts remote offer
                // "impolite" peer (higher ID) ignores remote offer
                const isPolite = socket.id < data.from;

                if (isPolite) {
                    console.log('We are polite peer - accepting remote offer and rolling back');
                    // Rollback to stable state by setting remote offer
                    // This will implicitly rollback our local offer
                    isRenegotiation = false; // Treat as new negotiation
                } else {
                    console.log('We are impolite peer - ignoring remote offer');
                    return;
                }
            }
            // If connecting but not negotiating, might be recovering from failure
            else if (state === 'connecting') {
                console.log('Connection in progress with', data.from, '- accepting offer to help recovery');
                isRenegotiation = false;
            }
        }

        // Create new connection if needed
        if (!isRenegotiation && !peerConnection) {
            peerConnection = createPeerConnection(data.from);
        }

        try {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));
            const answer = await peerConnection.createAnswer();
            await peerConnection.setLocalDescription(answer);

            console.log('📤 Sending answer to:', data.from);
            socket.emit(voiceAnswerSocketEvent, {
                answer: answer,
                to: data.from
            });

            // Process any queued ICE candidates for this peer
            if (pendingIceCandidates[data.from]) {
                console.log('Processing', pendingIceCandidates[data.from].length, 'queued ICE candidates for:', data.from);
                for (const candidate of pendingIceCandidates[data.from]) {
                    try {
                        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
                    } catch (error) {
                        console.error('Error adding queued ICE candidate:', error);
                    }
                }
                delete pendingIceCandidates[data.from];
            }
        } catch (error) {
            console.error('❌ Error handling voice offer:', error);
        }
    });

    // Listen for voice answers
    socket.on(voiceAnswerSocketEvent, async function(data) {
        console.log('📨 Received voice answer from:', data.from);

        let peerConnection = peerConnections[data.from];

        // If we don't have a peer connection, this answer is for a broadcast offer we closed.
        // Create a real peer connection and send a targeted offer to establish the connection.
        if (!peerConnection) {
            console.log('No peer connection exists for answer from:', data.from);
            console.log('Creating peer connection and sending targeted offer to establish connection');

            // Create a real peer connection for this peer
            peerConnection = createPeerConnection(data.from);

            // Send a new targeted offer to this peer
            try {
                const offer = await peerConnection.createOffer();
                await peerConnection.setLocalDescription(offer);

                console.log('📤 Sending targeted offer to:', data.from);
                socket.emit(voiceOfferSocketEvent, {
                    offer: offer,
                    to: data.from
                });

                // The remote peer will receive our offer and send a new answer
                // We'll receive that answer and process it normally
                return;
            } catch (error) {
                console.error('❌ Error creating targeted offer:', error);
                return;
            }
        }

        // Check the signaling state before trying to set remote description
        if (peerConnection.signalingState !== 'have-local-offer') {
            console.warn('⚠️ Peer connection not in correct state for answer. State:', peerConnection.signalingState);
            console.warn('This answer is probably for an old offer, ignoring it');
            return;
        }

        try {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
            console.log('✅ Set remote description for peer:', data.from);

            // Process any queued ICE candidates for this peer
            if (pendingIceCandidates[data.from]) {
                console.log('Processing', pendingIceCandidates[data.from].length, 'queued ICE candidates for:', data.from);
                for (const candidate of pendingIceCandidates[data.from]) {
                    try {
                        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
                    } catch (error) {
                        console.error('Error adding queued ICE candidate:', error);
                    }
                }
                delete pendingIceCandidates[data.from];
            }
        } catch (error) {
            console.error('❌ Error handling voice answer:', error, 'State was:', peerConnection.signalingState);
        }
    });

    // Listen for ICE candidates
    socket.on(voiceIceCandidateSocketEvent, async function(data) {
        console.log('Received ICE candidate from:', data.from);

        // Don't process our own candidates
        if (data.from === socket.id) {
            return;
        }

        const peerConnection = peerConnections[data.from];

        if (!peerConnection) {
            console.log('No peer connection yet for', data.from, '- candidate will be queued');
            return;
        }

        if (data.candidate) {
            // Check if remote description is set
            if (!peerConnection.remoteDescription) {
                console.log('Remote description not set yet, queuing ICE candidate for:', data.from);

                // Queue the candidate
                if (!pendingIceCandidates[data.from]) {
                    pendingIceCandidates[data.from] = [];
                }
                pendingIceCandidates[data.from].push(data.candidate);
                return;
            }

            try {
                await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
                console.log('✅ Added ICE candidate for:', data.from);
            } catch (error) {
                console.error('❌ Error adding ICE candidate:', error);
            }
        }
    });

    // Listen for user disconnections
    socket.on(disconnectSocketEvent, function(disconnectMsgObject) {
        // Clean up peer connections for disconnected users
        // Note: We can't reliably map socket IDs here, so we rely on connection state changes
        console.log('User disconnected');
    });
}

function handleAcceptMicChatChange(event) {
    const isChecked = event.target.checked;
    const statusText = document.getElementById('voiceChatStatus');

    // Update the muted state
    isVoiceChatMuted = !isChecked;

    console.log('🔊 Accept Mic Chat checkbox changed to:', isChecked, '(muted:', isVoiceChatMuted, ')');

    // Mute/unmute all existing remote audio elements
    document.querySelectorAll('audio[id^="remoteAudio_"]').forEach(audioElement => {
        audioElement.muted = isVoiceChatMuted;

        // If enabling, try to play
        if (!isVoiceChatMuted) {
            audioElement.play().catch(err => {
                console.warn('Could not play audio:', err);
            });
        }
    });

    // Update status text
    if (statusText && !isMicEnabled) {
        if (isChecked) {
            statusText.textContent = 'Ready to receive mic audio';
            statusText.style.color = '#28a745';
        } else {
            statusText.textContent = 'Mic chat disabled';
            statusText.style.color = '#dc3545';
        }
    }
}

async function toggleMicrophone() {
    const micButton = document.getElementById('micToggleButton');
    const micIcon = document.getElementById('micIcon');
    const micLabel = document.getElementById('micLabel');
    const statusText = document.getElementById('voiceChatStatus');

    if (!isMicEnabled) {
        // Enable microphone
        try {
            // First check if getUserMedia is supported
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error('getUserMedia is not supported in this browser');
            }

            // Check current permission state if available
            if (navigator.permissions && navigator.permissions.query) {
                try {
                    const permissionStatus = await navigator.permissions.query({ name: 'microphone' });
                    console.log('Microphone permission state:', permissionStatus.state);

                    if (permissionStatus.state === 'denied') {
                        statusText.textContent = 'Mic blocked - check browser settings';
                        statusText.style.color = '#dc3545';
                        alert('Microphone is blocked.\n\n1. Click the lock/info icon in the address bar\n2. Change Microphone to "Allow"\n3. Refresh the page');
                        return;
                    }
                } catch (e) {
                    console.log('Could not query permission status:', e);
                }
            }

            console.log('Requesting microphone access...');
            localStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true
                }
            });

            console.log('✅ Microphone access granted!');
            console.log('Audio tracks:', localStream.getAudioTracks().map(t => ({
                label: t.label,
                enabled: t.enabled,
                muted: t.muted,
                readyState: t.readyState
            })));

            // Force enable the track just in case
            localStream.getAudioTracks().forEach(track => {
                track.enabled = true;
                console.log('Track after enabling:', track.label, 'enabled:', track.enabled, 'muted:', track.muted);
            });

            isMicEnabled = true;

            // Update UI
            micButton.style.background = '#28a745';
            micIcon.textContent = '🎤';
            micLabel.textContent = 'Mic On';
            statusText.textContent = 'Microphone enabled - broadcasting';
            statusText.style.color = '#28a745';

            console.log('Microphone enabled, creating offer for all peers');

            // Log the local stream details
            console.log('📤 Local stream details:');
            localStream.getTracks().forEach((track, index) => {
                console.log(`  Track ${index}:`, {
                    kind: track.kind,
                    label: track.label,
                    enabled: track.enabled,
                    muted: track.muted,
                    readyState: track.readyState
                });

                // Monitor if we're actually capturing audio
                if (track.kind === 'audio') {
                    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
                    const microphone = audioContext.createMediaStreamSource(new MediaStream([track]));
                    const analyser = audioContext.createAnalyser();
                    microphone.connect(analyser);

                    const dataArray = new Uint8Array(analyser.frequencyBinCount);

                    const checkMicLevel = setInterval(() => {
                        analyser.getByteFrequencyData(dataArray);
                        const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
                        // Only log occasionally for debugging
                        // if (average > 0) {
                        //     console.log('🎤 LOCAL mic is capturing audio, level:', average.toFixed(2));
                        // }
                    }, 2000);

                    // Store so we can clear it later
                    window._localMicMonitor = checkMicLevel;
                }
            });

            // Add tracks to existing peer connections and force renegotiation
            Object.keys(peerConnections).forEach(peerId => {
                const pc = peerConnections[peerId];
                if (pc && (pc.connectionState === 'connected' || pc.connectionState === 'connecting')) {
                    console.log('📤 Adding track and renegotiating with existing peer:', peerId);

                    try {
                        // Check if we've already added a track to this connection
                        const senders = pc.getSenders();
                        const hasAudioTrack = senders.some(sender => sender.track && sender.track.kind === 'audio');

                        if (!hasAudioTrack) {
                            // Add the audio track
                            localStream.getTracks().forEach(track => {
                                console.log('➕ Adding track to existing connection:', peerId, 'track:', track.kind, track.label);
                                const sender = pc.addTrack(track, localStream);
                                console.log('   Sender added:', sender.track ? sender.track.kind : 'no track');
                            });

                            console.log('📊 After adding track, connection', peerId, 'has', pc.getSenders().length, 'senders');

                            // Now renegotiate by creating a new offer
                            pc.createOffer().then(offer => {
                                return pc.setLocalDescription(offer);
                            }).then(() => {
                                socket.emit(voiceOfferSocketEvent, {
                                    offer: pc.localDescription,
                                    to: peerId  // Send to specific peer
                                });
                                console.log('📤 Sent renegotiation offer to:', peerId);
                            }).catch(err => {
                                console.error('Error renegotiating with', peerId, ':', err);
                            });
                        }
                    } catch (error) {
                        console.error('Error adding track to peer', peerId, ':', error);
                    }
                }
            });

            // Also broadcast offer for any new peers that might join
            createOfferForNewPeer();

        } catch (error) {
            console.error('❌ Error accessing microphone:', error.name, '-', error.message);

            let errorMessage = 'Unable to access microphone.\n\n';

            if (error.name === 'NotAllowedError') {
                errorMessage += 'SYSTEM LEVEL BLOCK:\n' +
                    '1. Open System Settings\n' +
                    '2. Go to Privacy & Security → Microphone\n' +
                    '3. Enable "Google Chrome"\n' +
                    '4. Quit Chrome completely (⌘+Q)\n' +
                    '5. Reopen Chrome and try again\n\n' +
                    'OR check browser permissions:\n' +
                    '- Click the lock icon in address bar\n' +
                    '- Set Microphone to "Allow"';
            } else if (error.name === 'NotFoundError') {
                errorMessage += 'No microphone found on your device.';
            } else if (error.name === 'NotReadableError') {
                errorMessage += 'Microphone is being used by another application.\n' +
                    'Close other apps using the microphone and try again.';
            } else {
                errorMessage += error.message;
            }

            statusText.textContent = 'Microphone access denied - ' + error.name;
            statusText.style.color = '#dc3545';
            alert(errorMessage);
        }
    } else {
        // Disable microphone
        if (localStream) {
            localStream.getTracks().forEach(track => track.stop());
            localStream = null;
        }

        // Close all peer connections
        Object.keys(peerConnections).forEach(peerId => {
            if (peerConnections[peerId]) {
                peerConnections[peerId].close();
                delete peerConnections[peerId];
            }
        });

        connectedPeers.clear();
        isMicEnabled = false;

        // Update UI
        micButton.style.background = '#666';
        micIcon.textContent = '🎤';
        micLabel.textContent = 'Enable Mic';
        statusText.textContent = 'Microphone disabled';
        statusText.style.color = '#999';
    }
}

// Camera functions
async function populateCameraDevices() {
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(device => device.kind === 'videoinput');
        const cameraSelector = document.getElementById('cameraSelector');

        if (!cameraSelector) return;

        // Load saved preference
        let savedDeviceId = null;
        try {
            savedDeviceId = localStorage.getItem('selectedCameraDeviceId');
            if (savedDeviceId) {
                console.log('📷 Found saved camera preference:', savedDeviceId);
            }
        } catch (error) {
            console.warn('Could not load camera preference:', error);
        }

        // Clear existing options except the first placeholder
        cameraSelector.innerHTML = '<option value="">Select Camera...</option>';

        videoDevices.forEach(device => {
            const option = document.createElement('option');
            option.value = device.deviceId;
            option.text = device.label || `Camera ${cameraSelector.options.length}`;

            // Select the saved device if it matches
            if (savedDeviceId && device.deviceId === savedDeviceId) {
                option.selected = true;
                selectedCameraDeviceId = savedDeviceId;
                console.log('✅ Auto-selected saved camera:', device.label || option.text);
            }

            cameraSelector.appendChild(option);
        });

        console.log('📹 Found', videoDevices.length, 'camera(s)');
    } catch (error) {
        console.error('Error enumerating camera devices:', error);
    }
}

async function handleCameraChange(event) {
    const newDeviceId = event.target.value;

    if (!newDeviceId) return;

    selectedCameraDeviceId = newDeviceId;

    // Save to localStorage for persistence
    try {
        localStorage.setItem('selectedCameraDeviceId', newDeviceId);
        console.log('✅ Saved camera preference to localStorage:', newDeviceId);
    } catch (error) {
        console.warn('Could not save camera preference:', error);
    }

    // If camera is already enabled, restart with new device
    if (isCameraEnabled) {
        await toggleCamera(); // Turn off
        await toggleCamera(); // Turn back on with new device
    }
}

function handleAcceptCameraChange(event) {
    const isChecked = event.target.checked;
    const statusText = document.getElementById('voiceChatStatus');

    console.log('📹 Accept Camera checkbox changed to:', isChecked);

    // Show/hide remote camera feeds container based on checkbox
    const remoteCameraFeeds = document.getElementById('remoteCameraFeeds');
    if (remoteCameraFeeds) {
        remoteCameraFeeds.style.display = isChecked ? 'block' : 'none';
    }

    // If checkbox is now checked, process any existing peer connections to display their video tracks
    if (isChecked) {
        console.log('📹 Accept Camera enabled - checking existing peer connections for video tracks');
        const remoteCameraContainer = document.getElementById('remoteCameraContainer');

        if (remoteCameraContainer && peerConnections) {
            Object.keys(peerConnections).forEach(peerId => {
                const pc = peerConnections[peerId];
                if (pc && pc.connectionState === 'connected') {
                    // Check if this peer has video receivers
                    const receivers = pc.getReceivers();
                    const videoReceivers = receivers.filter(r => r.track && r.track.kind === 'video' && r.track.readyState === 'live');

                    if (videoReceivers.length > 0) {
                        console.log('   Found', videoReceivers.length, 'video track(s) from peer:', peerId);

                        // Check if we already have a video element for this peer
                        let videoElement = document.getElementById('remoteVideo_' + peerId);

                        if (!videoElement) {
                            console.log('   Creating video element for peer:', peerId);

                            // Get the stream from the first video receiver
                            const remoteStream = videoReceivers[0].track ? new MediaStream([videoReceivers[0].track]) : null;

                            if (remoteStream) {
                                // Create wrapper div
                                const videoWrapper = document.createElement('div');
                                videoWrapper.id = 'remoteVideoWrapper_' + peerId;
                                videoWrapper.style.cssText = 'position: relative; background: #000; border-radius: 6px; overflow: hidden; min-height: 200px; width: 100%;';

                                // Create label
                                const label = document.createElement('div');
                                label.style.cssText = 'position: absolute; top: 8px; left: 8px; background: rgba(0,0,0,0.7); color: white; padding: 4px 8px; border-radius: 4px; font-size: 11px; z-index: 1;';
                                label.textContent = 'Peer ' + peerId.substring(0, 8);
                                videoWrapper.appendChild(label);

                                // Create video element
                                videoElement = document.createElement('video');
                                videoElement.id = 'remoteVideo_' + peerId;
                                videoElement.autoplay = true;
                                videoElement.playsinline = true;
                                videoElement.muted = false; // Don't mute remote video
                                videoElement.style.cssText = 'width: 100%; height: auto; min-height: 200px; display: block; border-radius: 6px; background: #000;';
                                videoWrapper.appendChild(videoElement);

                                remoteCameraContainer.appendChild(videoWrapper);

                                // Set the stream
                                videoElement.srcObject = remoteStream;
                                remoteCameraStreams[peerId] = remoteStream;

                                // Try to play video
                                videoElement.play().then(() => {
                                    console.log('   ✅ Video playback started for peer:', peerId);
                                }).catch(err => {
                                    console.warn('   ⚠️ Video autoplay blocked:', err.message);
                                });

                                // Show the container
                                if (remoteCameraFeeds) {
                                    remoteCameraFeeds.style.display = 'block';
                                }

                                // Auto-expand the Camera section so users can see the remote peer
                                const cameraContent = document.getElementById('camera-content');
                                if (cameraContent && cameraContent.style.display === 'none') {
                                    console.log('📹 Auto-expanding Camera section to show remote peer');
                                    cameraContent.style.display = 'block';
                                    // Update the collapse indicator
                                    const cameraHeader = document.querySelector('[data-target="camera-content"]');
                                    if (cameraHeader) {
                                        const indicator = cameraHeader.querySelector('.collapse-indicator');
                                        if (indicator) {
                                            indicator.textContent = '▼';
                                        }
                                    }
                                }
                            }
                        } else {
                            console.log('   Video element already exists for peer:', peerId);
                        }
                    }
                }
            });
        }
    }

    // Update status text
    if (statusText && !isCameraEnabled) {
        if (isChecked) {
            statusText.textContent = 'Ready to receive camera feeds';
            statusText.style.color = '#28a745';
        } else {
            statusText.textContent = 'Camera disabled';
            statusText.style.color = '#dc3545';
        }
    }
}

async function switchCamera() {
    console.log('🔄 Switching camera...');

    if (!isCameraEnabled) {
        console.log('⚠️ Camera not enabled, cannot switch');
        return;
    }

    try {
        // Get list of video devices
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(device => device.kind === 'videoinput');

        if (videoDevices.length < 2) {
            console.log('⚠️ Only one camera available, cannot switch');
            return;
        }

        // Find current camera index
        const currentDeviceId = selectedCameraDeviceId;
        const currentIndex = videoDevices.findIndex(device => device.deviceId === currentDeviceId);

        // Get next camera (wrap around to 0 if at end)
        const nextIndex = (currentIndex + 1) % videoDevices.length;
        const nextDevice = videoDevices[nextIndex];

        console.log('📹 Switching from camera', currentIndex, 'to camera', nextIndex);
        console.log('   From:', videoDevices[currentIndex]?.label || 'Unknown');
        console.log('   To:', nextDevice.label || 'Unknown');

        // Update selected device
        selectedCameraDeviceId = nextDevice.deviceId;

        // Save to localStorage
        try {
            localStorage.setItem('selectedCameraDeviceId', nextDevice.deviceId);
            console.log('✅ Saved camera preference to localStorage');
        } catch (err) {
            console.warn('Could not save camera preference:', err);
        }

        // Update dropdown
        const cameraSelector = document.getElementById('cameraSelector');
        if (cameraSelector) {
            cameraSelector.value = nextDevice.deviceId;
        }

        // Stop current stream
        if (localCameraStream) {
            localCameraStream.getTracks().forEach(track => {
                console.log('   Stopping track:', track.label);
                track.stop();
            });
            localCameraStream = null;
        }

        // Start new camera with the selected device
        const localCameraVideo = document.getElementById('localCameraVideo');
        const localCameraPreview = document.getElementById('localCameraPreview');

        const constraints = {
            video: {
                width: { ideal: 1280 },
                height: { ideal: 720 },
                deviceId: { exact: nextDevice.deviceId }
            }
        };

        localCameraStream = await navigator.mediaDevices.getUserMedia(constraints);

        console.log('✅ New camera stream acquired');
        console.log('Video tracks:', localCameraStream.getVideoTracks().map(t => ({
            label: t.label,
            enabled: t.enabled,
            readyState: t.readyState
        })));

        // Show local preview
        if (localCameraVideo) {
            localCameraVideo.srcObject = localCameraStream;
        }
        if (localCameraPreview) {
            localCameraPreview.style.display = 'block';
        }

        // Replace video tracks in all peer connections
        Object.keys(peerConnections).forEach(peerId => {
            const pc = peerConnections[peerId];
            if (pc && (pc.connectionState === 'connected' || pc.connectionState === 'connecting')) {
                console.log('📤 Updating video track for peer:', peerId);

                const senders = pc.getSenders();
                const videoSender = senders.find(sender => sender.track && sender.track.kind === 'video');

                if (videoSender && localCameraStream.getVideoTracks().length > 0) {
                    const newVideoTrack = localCameraStream.getVideoTracks()[0];
                    videoSender.replaceTrack(newVideoTrack).then(() => {
                        console.log('   ✅ Replaced video track for peer:', peerId);
                    }).catch(err => {
                        console.error('   ❌ Error replacing track for peer', peerId, ':', err);
                    });
                }
            }
        });

        console.log('✅ Camera switched successfully');
    } catch (error) {
        console.error('❌ Error switching camera:', error);
        const statusText = document.getElementById('voiceChatStatus');
        if (statusText) {
            statusText.textContent = 'Error switching camera: ' + error.message;
            statusText.style.color = '#dc3545';
        }
    }
}

async function toggleCamera() {
    const cameraButton = document.getElementById('cameraToggleButton');
    const cameraSwitchButton = document.getElementById('cameraSwitchButton');
    const cameraIcon = document.getElementById('cameraIcon');
    const cameraLabel = document.getElementById('cameraLabel');
    const cameraStatus = document.getElementById('cameraStatus');
    const localCameraPreview = document.getElementById('localCameraPreview');
    const localCameraVideo = document.getElementById('localCameraVideo');

    if (!isCameraEnabled) {
        // Enable camera
        try {
            // Check if getUserMedia is supported
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error('getUserMedia is not supported in this browser');
            }

            // Check camera permission state if available
            if (navigator.permissions && navigator.permissions.query) {
                try {
                    const permissionStatus = await navigator.permissions.query({ name: 'camera' });
                    console.log('Camera permission state:', permissionStatus.state);

                    if (permissionStatus.state === 'denied') {
                        if (cameraStatus) {
                            cameraStatus.textContent = 'Camera blocked - check browser settings';
                            cameraStatus.style.color = '#dc3545';
                        }
                        alert('Camera is blocked.\n\n1. Click the lock/info icon in the address bar\n2. Change Camera to "Allow"\n3. Refresh the page');
                        return;
                    }
                } catch (e) {
                    console.log('Could not query camera permission status:', e);
                }
            }

            console.log('Requesting camera access...');

            const constraints = {
                video: {
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                }
            };

            // Use selected device if specified, otherwise default to user-facing camera
            if (selectedCameraDeviceId) {
                constraints.video.deviceId = { exact: selectedCameraDeviceId };
            } else {
                constraints.video.facingMode = 'user';
            }

            localCameraStream = await navigator.mediaDevices.getUserMedia(constraints);

            console.log('✅ Camera access granted!');
            console.log('Video tracks:', localCameraStream.getVideoTracks().map(t => ({
                label: t.label,
                enabled: t.enabled,
                readyState: t.readyState
            })));

            // Update selectedCameraDeviceId to match the actual camera we got
            const videoTrack = localCameraStream.getVideoTracks()[0];
            if (videoTrack) {
                const settings = videoTrack.getSettings();
                if (settings.deviceId && settings.deviceId !== selectedCameraDeviceId) {
                    console.log('📹 Updating selectedCameraDeviceId to actual device:', settings.deviceId);
                    selectedCameraDeviceId = settings.deviceId;
                    try {
                        localStorage.setItem('selectedCameraDeviceId', settings.deviceId);
                    } catch (e) {}
                }
            }

            // Show local preview
            if (localCameraVideo) {
                localCameraVideo.srcObject = localCameraStream;
            }
            if (localCameraPreview) {
                localCameraPreview.style.display = 'block';
            }

            isCameraEnabled = true;

            // Update UI
            cameraButton.style.background = '#28a745';
            cameraIcon.textContent = '📹';
            cameraLabel.textContent = 'Camera On';
            if (cameraStatus) {
                cameraStatus.textContent = 'Broadcasting...';
                cameraStatus.style.color = '#28a745';
            }

            // Enable camera switch button
            if (cameraSwitchButton) {
                cameraSwitchButton.disabled = false;
                cameraSwitchButton.style.background = '#007bff';
            }

            console.log('Camera enabled, adding to peer connections');

            // Add video tracks to existing peer connections
            Object.keys(peerConnections).forEach(peerId => {
                const pc = peerConnections[peerId];
                if (pc && (pc.connectionState === 'connected' || pc.connectionState === 'connecting')) {
                    console.log('📤 Adding video track to existing peer:', peerId);

                    try {
                        const senders = pc.getSenders();
                        const hasVideoTrack = senders.some(sender => sender.track && sender.track.kind === 'video');

                        if (!hasVideoTrack) {
                            localCameraStream.getVideoTracks().forEach(track => {
                                console.log('➕ Adding video track to connection:', peerId, 'track:', track.label);
                                pc.addTrack(track, localCameraStream);
                            });

                            // Renegotiate
                            pc.createOffer().then(offer => {
                                return pc.setLocalDescription(offer);
                            }).then(() => {
                                socket.emit(voiceOfferSocketEvent, {
                                    offer: pc.localDescription,
                                    to: peerId
                                });
                                console.log('📤 Sent camera renegotiation offer to:', peerId);
                            }).catch(err => {
                                console.error('Error renegotiating camera with', peerId, ':', err);
                            });
                        }
                    } catch (error) {
                        console.error('Error adding camera track to peer', peerId, ':', error);
                    }
                }
            });

            // Refresh camera devices list (now we'll have labels)
            populateCameraDevices();

        } catch (error) {
            console.error('❌ Error accessing camera:', error.name, '-', error.message);

            let errorMessage = 'Unable to access camera.\n\n';

            if (error.name === 'NotAllowedError') {
                errorMessage += 'SYSTEM LEVEL BLOCK:\n' +
                    '1. Open System Settings\n' +
                    '2. Go to Privacy & Security → Camera\n' +
                    '3. Enable your browser\n' +
                    '4. Quit browser completely\n' +
                    '5. Reopen and try again\n\n' +
                    'OR check browser permissions:\n' +
                    '- Click the lock icon in address bar\n' +
                    '- Set Camera to "Allow"';
            } else if (error.name === 'NotFoundError') {
                errorMessage += 'No camera found on your device.';
            } else if (error.name === 'OverconstrainedError') {
                errorMessage += 'Selected camera is not available.\n' +
                    'Try selecting a different camera from the dropdown.';
                // Clear the invalid saved preference
                selectedCameraDeviceId = null;
                try {
                    localStorage.removeItem('selectedCameraDeviceId');
                } catch (e) {}
            } else if (error.name === 'NotReadableError') {
                errorMessage += 'Camera is being used by another application.\n' +
                    'Close other apps using the camera and try again.';
            } else {
                errorMessage += error.message;
            }

            if (cameraStatus) {
                cameraStatus.textContent = 'Camera access denied - ' + error.name;
                cameraStatus.style.color = '#dc3545';
            }
            alert(errorMessage);
        }
    } else {
        // Disable camera
        if (localCameraStream) {
            localCameraStream.getTracks().forEach(track => track.stop());
            localCameraStream = null;
        }

        // Hide local preview
        if (localCameraPreview) {
            localCameraPreview.style.display = 'none';
        }
        if (localCameraVideo) {
            localCameraVideo.srcObject = null;
        }

        isCameraEnabled = false;

        // Update UI
        cameraButton.style.background = '#666';
        cameraIcon.textContent = '📹';
        cameraLabel.textContent = 'Enable Camera';
        if (cameraStatus) {
            cameraStatus.textContent = 'Camera off';
            cameraStatus.style.color = '#999';
        }

        // Disable camera switch button
        if (cameraSwitchButton) {
            cameraSwitchButton.disabled = true;
            cameraSwitchButton.style.background = '#666';
        }

        console.log('Camera disabled');
    }
}

// Notify when peer count changes
function notifyPeerCountChange(isJoin, count) {
    const message = isJoin
        ? `🟢 Someone joined! Peers: ${count}`
        : `🔴 Someone left. Peers: ${count}`;
    console.log('='.repeat(50));
    console.log('🚨 PEER COUNT NOTIFICATION 🚨');
    console.log('   Action:', isJoin ? 'JOIN' : 'LEAVE');
    console.log('   New count:', count);
    console.log('   Message:', message);
    console.log('='.repeat(50));
    alert(message);
}

function updatePeerCount() {
    console.log('>>> updatePeerCount() called');
    console.log('    lastPeerCount:', lastPeerCount);
    console.log('    peerConnections keys:', Object.keys(peerConnections));

    const peerCountElement = document.getElementById('voiceChatPeers');
    console.log('    peerCountElement found:', !!peerCountElement);

    if (peerCountElement) {
        const count = Object.keys(peerConnections).length;
        console.log('    current count:', count);

        // Make peer count more prominent
        peerCountElement.textContent = '👥 PEERS: ' + count;
        peerCountElement.style.fontSize = '18px';
        peerCountElement.style.fontWeight = 'bold';
        peerCountElement.style.padding = '5px 10px';
        peerCountElement.style.backgroundColor = count > 0 ? '#28a745' : '#6c757d';
        peerCountElement.style.color = 'white';
        peerCountElement.style.borderRadius = '5px';

        console.log('    Comparing: count=' + count + ' vs lastPeerCount=' + lastPeerCount);

        // Notify if peer count changed
        if (count > lastPeerCount) {
            console.log('    >>> COUNT INCREASED - calling notifyPeerCountChange(true)');
            notifyPeerCountChange(true, count);  // Someone joined
        } else if (count < lastPeerCount) {
            console.log('    >>> COUNT DECREASED - calling notifyPeerCountChange(false)');
            notifyPeerCountChange(false, count); // Someone left
        } else {
            console.log('    >>> COUNT UNCHANGED - no notification');
        }
        lastPeerCount = count;
        console.log('    lastPeerCount updated to:', lastPeerCount);

        // Debug: List all remote audio elements
        const audioElements = document.querySelectorAll('audio[id^="remoteAudio_"]');
        console.log('Remote audio elements:', audioElements.length);
        audioElements.forEach(audio => {
            console.log('  -', audio.id,
                'srcObject:', !!audio.srcObject,
                'paused:', audio.paused,
                'muted:', audio.muted,
                'volume:', audio.volume,
                'readyState:', audio.readyState);

            if (audio.srcObject) {
                const tracks = audio.srcObject.getAudioTracks();
                console.log('    Tracks:', tracks.length);
                tracks.forEach(track => {
                    console.log('      Track:', track.label, 'enabled:', track.enabled, 'readyState:', track.readyState);
                });
            }
        });
    }
}

function createPeerConnection(peerId) {
    // If we already have a connection to this peer, check its state
    if (peerConnections[peerId]) {
        const existing = peerConnections[peerId];
        const state = existing.connectionState;

        // If it's connected or connecting, reuse it
        if (state === 'connected' || state === 'connecting' || state === 'new') {
            console.log('Reusing existing peer connection for:', peerId, 'state:', state);
            return existing;
        }

        // If it's failed/disconnected/closed, clean it up and create new
        console.log('Cleaning up old peer connection for:', peerId, 'state:', state);
        existing.close();
        delete peerConnections[peerId];
    }

    console.log('🆕🆕🆕 Creating NEW peer connection for:', peerId, '🆕🆕🆕');
    const peerConnection = new RTCPeerConnection(iceServers);
    peerConnections[peerId] = peerConnection;

    // Add local stream tracks if microphone is enabled
    if (localStream) {
        console.log('   Local stream has', localStream.getTracks().length, 'tracks');
        localStream.getTracks().forEach(track => {
            console.log('   ➕ Adding local track:', track.kind, track.label, 'enabled:', track.enabled);
            const sender = peerConnection.addTrack(track, localStream);
            console.log('      Sender added:', sender.track ? sender.track.kind : 'no track');
        });
    } else {
        console.log('   ⚠️ No local stream - creating receive-only connection');
    }

    // Log current senders for this connection
    console.log('📊 Peer connection', peerId, 'now has', peerConnection.getSenders().length, 'senders');
    peerConnection.getSenders().forEach((sender, idx) => {
        if (sender.track) {
            console.log('   Sender', idx, ':', sender.track.kind, sender.track.label, 'enabled:', sender.track.enabled);
        }
    });

    // Handle ICE candidates
    peerConnection.onicecandidate = function(event) {
        if (event.candidate) {
            console.log('Sending ICE candidate to peer:', peerId);
            socket.emit(voiceIceCandidateSocketEvent, {
                candidate: event.candidate,
                to: peerId
            });
        }
    };

    // Handle remote tracks (incoming audio/video from other users)
    peerConnection.ontrack = function(event) {
        console.log('🎵📹 RECEIVED REMOTE TRACK from peer:', peerId);
        console.log('   Track kind:', event.track.kind);
        console.log('   Track enabled:', event.track.enabled);
        console.log('   Track muted:', event.track.muted);
        console.log('   Track readyState:', event.track.readyState);
        console.log('   Streams:', event.streams.length);

        const remoteStream = event.streams[0];

        if (event.track.kind === 'audio') {
            // Handle audio track
            let audioElement = document.getElementById('remoteAudio_' + peerId);
            if (!audioElement) {
                audioElement = document.createElement('audio');
                audioElement.id = 'remoteAudio_' + peerId;
                audioElement.autoplay = true;
                audioElement.muted = isVoiceChatMuted;
                audioElement.volume = 1.0;
                audioElement.style.display = 'none';
                document.body.appendChild(audioElement);
                console.log('   ✅ Created audio element:', audioElement.id, 'muted:', audioElement.muted);
            } else {
                console.log('   ♻️ Reusing existing audio element:', audioElement.id);
            }

            audioElement.srcObject = remoteStream;
            console.log('   📡 Set srcObject with', remoteStream.getAudioTracks().length, 'audio tracks');

            // Try to play audio
            const playPromise = audioElement.play();
            if (playPromise !== undefined) {
                playPromise.then(() => {
                    console.log('✅ Audio playback started for peer:', peerId);
                }).catch(err => {
                    console.warn('⚠️ Autoplay blocked:', err.message);
                    console.log('💡 User should check the "Accept Mic Chat" checkbox to enable audio');
                });
            }

            // Monitor audio levels (for debugging)
            if (window.AudioContext || window.webkitAudioContext) {
                try {
                    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
                    const source = audioContext.createMediaStreamSource(remoteStream);
                    const analyser = audioContext.createAnalyser();
                    source.connect(analyser);

                    const dataArray = new Uint8Array(analyser.frequencyBinCount);
                    let silenceCount = 0;

                    const checkAudio = setInterval(() => {
                        analyser.getByteFrequencyData(dataArray);
                        const average = dataArray.reduce((a, b) => a + b) / dataArray.length;

                        if (average > 0) {
                            silenceCount = 0;
                        } else {
                            silenceCount++;
                            if (silenceCount === 30) {
                                console.warn('⚠️ No audio detected from peer', peerId, 'for 30 seconds');
                                silenceCount = 0;
                            }
                        }
                    }, 1000);

                    peerConnection._audioCheckInterval = checkAudio;
                } catch (e) {
                    console.log('Could not set up audio monitoring:', e);
                }
            }
        } else if (event.track.kind === 'video') {
            // Handle video track
            console.log('📹 Received video track from peer:', peerId);
            console.log('   Stream ID:', remoteStream.id);
            console.log('   Video tracks in stream:', remoteStream.getVideoTracks().length);

            // Check if user has accepted camera feeds
            const acceptCameraCheckbox = document.getElementById('acceptCameraCheckbox');
            console.log('   Accept Camera checkbox found:', !!acceptCameraCheckbox);
            console.log('   Accept Camera checkbox checked:', acceptCameraCheckbox ? acceptCameraCheckbox.checked : 'N/A');

            if (!acceptCameraCheckbox || !acceptCameraCheckbox.checked) {
                console.log('⚠️ Camera feed rejected - user has not enabled "Accept Camera"');
                console.log('   Please check the "Accept Camera" checkbox to see remote cameras');
                return;
            }

            const remoteCameraContainer = document.getElementById('remoteCameraContainer');
            const remoteCameraFeeds = document.getElementById('remoteCameraFeeds');

            console.log('   Remote camera container found:', !!remoteCameraContainer);
            console.log('   Remote camera feeds found:', !!remoteCameraFeeds);

            if (!remoteCameraContainer) {
                console.warn('❌ Remote camera container not found - camera section may not be loaded');
                return;
            }

            // Show remote camera feeds container
            if (remoteCameraFeeds) {
                remoteCameraFeeds.style.display = 'block';
            }

            // Auto-expand the Camera section so users can see the remote peer
            const cameraContent = document.getElementById('camera-content');
            if (cameraContent && cameraContent.style.display === 'none') {
                console.log('📹 Auto-expanding Camera section to show remote peer');
                cameraContent.style.display = 'block';
                // Update the collapse indicator
                const cameraHeader = document.querySelector('[data-target="camera-content"]');
                if (cameraHeader) {
                    const indicator = cameraHeader.querySelector('.collapse-indicator');
                    if (indicator) {
                        indicator.textContent = '▼';
                    }
                }
            }

            // Create or get video element for this peer
            let videoElement = document.getElementById('remoteVideo_' + peerId);
            let videoWrapper = document.getElementById('remoteVideoWrapper_' + peerId);

            if (!videoElement) {
                // Create wrapper div
                videoWrapper = document.createElement('div');
                videoWrapper.id = 'remoteVideoWrapper_' + peerId;
                videoWrapper.style.cssText = 'position: relative; background: #000; border-radius: 6px; overflow: hidden; min-height: 200px; width: 100%;';

                // Create label
                const label = document.createElement('div');
                label.style.cssText = 'position: absolute; top: 8px; left: 8px; background: rgba(0,0,0,0.7); color: white; padding: 4px 8px; border-radius: 4px; font-size: 11px; z-index: 1;';
                label.textContent = 'Peer ' + peerId.substring(0, 8);
                videoWrapper.appendChild(label);

                // Create video element
                videoElement = document.createElement('video');
                videoElement.id = 'remoteVideo_' + peerId;
                videoElement.autoplay = true;
                videoElement.playsinline = true;
                videoElement.muted = false; // Don't mute remote video
                videoElement.style.cssText = 'width: 100%; height: auto; min-height: 200px; display: block; border-radius: 6px; background: #000;';
                videoWrapper.appendChild(videoElement);

                remoteCameraContainer.appendChild(videoWrapper);
                console.log('   ✅ Created video element:', videoElement.id);
            }

            // Store the stream
            remoteCameraStreams[peerId] = remoteStream;
            videoElement.srcObject = remoteStream;

            console.log('   📹 Set video srcObject with', remoteStream.getVideoTracks().length, 'video tracks');
            console.log('   📹 Video element ID:', videoElement.id);
            console.log('   📹 Video element in DOM:', document.body.contains(videoElement));
            console.log('   📹 Parent container:', remoteCameraContainer.id, 'children:', remoteCameraContainer.children.length);

            // Try to play video
            videoElement.play().then(() => {
                console.log('✅✅✅ Video playback started for peer:', peerId, '✅✅✅');
                console.log('   Video element visible size:', videoElement.offsetWidth, 'x', videoElement.offsetHeight);
            }).catch(err => {
                console.warn('⚠️ Video autoplay blocked:', err.message);
                console.log('💡 Click on the video to start playback');
            });
        }
    };

    // Handle connection state changes
    peerConnection.onconnectionstatechange = function() {
        console.log('🔄 Peer connection state for', peerId, ':', peerConnection.connectionState);
        if (peerConnection.connectionState === 'disconnected' ||
            peerConnection.connectionState === 'failed' ||
            peerConnection.connectionState === 'closed') {
            // Clean up audio monitoring
            if (peerConnection._audioCheckInterval) {
                clearInterval(peerConnection._audioCheckInterval);
            }
            // Clean up audio element
            const audioElement = document.getElementById('remoteAudio_' + peerId);
            if (audioElement) {
                audioElement.remove();
            }
            delete peerConnections[peerId];
            connectedPeers.delete(peerId);
            console.log('❌ Cleaned up peer connection:', peerId);
            updatePeerCount();
        } else if (peerConnection.connectionState === 'connected') {
            connectedPeers.add(peerId);
            console.log('✅✅✅ Peer CONNECTED:', peerId, '✅✅✅');
            console.log('   Remote tracks:', peerConnection.getReceivers().length);
            console.log('   Local tracks:', peerConnection.getSenders().length);
            updatePeerCount();
        }
    };

    // Handle ICE connection state
    peerConnection.oniceconnectionstatechange = function() {
        console.log('ICE connection state for', peerId, ':', peerConnection.iceConnectionState);
    };

    updatePeerCount();
    return peerConnection;
}

async function createOfferForNewPeer() {
    if (!localStream) {
        console.log('No local stream available');
        return;
    }

    console.log('📢 Broadcasting offer to room - existing peers will create connections');

    // We're just broadcasting that we have a mic enabled
    // Remote peers will create peer connections and send us back their stream
    console.log('📤 Broadcasting offer with', localStream.getTracks().length, 'tracks');

    // Just send a simple offer - the WebRTC negotiation will happen when peers respond
    // The answering peer will create their connection, and we'll create ours when we get the answer
    const tempPc = new RTCPeerConnection(iceServers);

    // Add tracks to create a proper SDP
    localStream.getTracks().forEach(track => {
        tempPc.addTrack(track, localStream);
    });

    try {
        const offer = await tempPc.createOffer();
        await tempPc.setLocalDescription(offer);

        socket.emit(voiceOfferSocketEvent, {
            offer: offer
        });

        // Close temp connection - we'll create real ones when we get answers
        setTimeout(() => tempPc.close(), 1000);
    } catch (error) {
        console.error('Error creating offer:', error);
    }
}
//HTML EVENTS///////////////////////////////////////////////////////////////////////////HTML EVENTS////////////////////////HTML EVENTS//

//EPHEMERAL MEDIA UPLOADS///////////////////////////////////////////////////////////////////////////EPHEMERAL MEDIA UPLOADS//
// Uploaded images/videos are stored on the server under a generated name (ROOMNAME-ALIAS-timestamp.ext)
// only until every client in the room at broadcast time has downloaded them. Each client keeps its
// own copy as a blob URL. Clients who join later never get it and are told to ask for a re-upload.

function isPresentationAlias() {
    return ($('#chatClientUser').val() || '').toLowerCase() === masterAlias.toLowerCase();
}

// A notice in this client's chat only (never sent to the server)
function showLocalMediaNotice(text) {
    $("<span/>").attr("class", "medianotification").text(text).prependTo("#messagesdiv");
}

function showUnavailableUploadedMediaNotice(filename, kind, entry, action) {
    let what = action ? 'The Presentation Alias sent "' + action + '" for' : 'The Presentation Alias shared';
    if (entry && entry.status === 'downloading') {
        showLocalMediaNotice('The ' + kind + ' uploaded (' + filename + ') has not completed downloading to your session. Please wait. You are at ' + entry.percent + '%.');
    } else {
        showLocalMediaNotice(what + ' the uploaded ' + kind + ' ' + filename + ', but it is not on your client. Ask for it to be re-uploaded if you want to see it.');
    }
}

// Same origin as the page, so always https: the page is served over https either by this
// service or by Apache in front of it (USE_HTTPS=false only means Apache handles the https)
function uploadedMediaDownloadUrl(msg) {
    return msg.MEDIAPATH;
}

function uploadedMediaFilenameForUrl(url) {
    if (!url) return null;
    for (const [filename, entry] of uploadedMedia) {
        if (entry.url === url) return filename;
    }
    return null;
}

function uploadedVideoOption(filename) {
    return $('#selectvideos option').filter(function() {
        return $(this).attr('data-mediafilename') === filename;
    });
}

// Tell the server this client is done with the file (downloaded, failed, or no longer wanted)
function confirmMediaDownloaded(filename) {
    socket.emit('mediadownloaded', { MEDIAFILENAME: filename });
}

function onUploadedMediaBroadcast(kind, msg) {
    const filename = msg.MEDIAFILENAME;
    if (!filename) return;
    const entry = { kind: kind, filename: filename, url: null, status: 'downloading', percent: 0, xhr: null };
    uploadedMedia.set(filename, entry);
    const thumb = renderUploadedMediaThumbnail(kind, msg, entry);

    // This browser uploaded it: use the local file instead of downloading it back
    const localFile = localUploadFiles.get(msg.MEDIAUPLOADTOKEN);
    if (localFile) {
        localUploadFiles.delete(msg.MEDIAUPLOADTOKEN);
        markUploadedMediaReady(entry, URL.createObjectURL(localFile), thumb);
        confirmMediaDownloaded(filename);
        return;
    }

    const xhr = new XMLHttpRequest();
    entry.xhr = xhr;
    xhr.open('GET', uploadedMediaDownloadUrl(msg), true);
    xhr.responseType = 'blob';
    xhr.onprogress = function(event) {
        const total = event.lengthComputable ? event.total : msg.MEDIASIZE;
        if (total) {
            entry.percent = Math.min(100, Math.floor(event.loaded / total * 100));
            thumb.caption.text(filename + ' - downloading ' + entry.percent + '%');
        }
    };
    xhr.onload = function() {
        entry.xhr = null;
        if (xhr.status === 200) {
            markUploadedMediaReady(entry, URL.createObjectURL(xhr.response), thumb);
        } else {
            markUploadedMediaFailed(entry, thumb, 'HTTP ' + xhr.status);
        }
        confirmMediaDownloaded(filename);
    };
    xhr.onerror = function() {
        entry.xhr = null;
        markUploadedMediaFailed(entry, thumb, 'network error');
        confirmMediaDownloaded(filename);
    };
    xhr.send();
}

function renderUploadedMediaThumbnail(kind, msg, entry) {
    //server date and user
    $("<div>").prependTo("#messagesdiv").attr({
        class: "right-aligned-container"
    }).append(
        $("<span>").attr({ class: "remoteChatClientUser" }).text((msg.CHATCLIENTUSER || '') + "(" + formatChatServerUserIp(msg.CHATSERVERUSER || '') + ")"),
        $("<span>").attr({ class: "serverdate" }).text(" [" + msg.CHATSERVERDATE + "]")
    );

    const container = $("<div>").attr({ class: "chat-image-container", 'data-mediafilename': entry.filename });
    const caption = $("<div>").attr({ class: "uploaded-media-caption" }).text(entry.filename + ' - downloading 0%');
    let media;
    let clickTarget;
    if (kind === 'image') {
        media = $("<img/>").attr({
            alt: entry.filename,
            class: "photosformthumbnail",
            draggable: "false"
        }).on("contextmenu", function(e) { e.preventDefault(); });
        clickTarget = media;
        container.append(media);
    } else {
        media = $("<video/>").attr({
            class: "video-thumbnail",
            preload: "metadata",
            muted: true,
            width: "120",
            height: "80",
            controlsList: "nodownload",
            draggable: "false"
        }).on("contextmenu", function(e) { e.preventDefault(); });
        // Seek a little so the thumbnail shows an actual frame
        media.on('loadedmetadata', function() {
            this.currentTime = 0.1;
        });
        clickTarget = $("<div/>").attr({ class: "video-thumbnail-container" })
            .append(media)
            .append($("<div/>").attr({ class: "play-button-overlay" }).html("▶️"));
        container.append(clickTarget);
    }
    clickTarget.on("click", function() {
        onUploadedMediaThumbnailClick(entry.filename);
    });
    container.append(caption).prependTo("#messagesdiv");
    return { media: media, caption: caption };
}

function markUploadedMediaReady(entry, blobUrl, thumb) {
    entry.url = blobUrl;
    entry.status = 'ready';
    entry.percent = 100;
    thumb.media.attr('src', blobUrl);
    thumb.caption.text(entry.filename);
}

function markUploadedMediaFailed(entry, thumb, reason) {
    entry.status = 'failed';
    thumb.caption.text(entry.filename + ' - download failed (' + reason + ')');
    console.log('Uploaded media download failed:', entry.filename, reason);
}

// Tap/click on an uploaded thumbnail in chat: load it for this client;
// the Presentation Alias also loads it for everyone (by filename)
function onUploadedMediaThumbnailClick(filename) {
    const entry = uploadedMedia.get(filename);
    if (!entry || entry.status !== 'ready') {
        if (entry && entry.status === 'downloading') {
            showLocalMediaNotice('The ' + (entry.kind) + ' uploaded (' + filename + ') has not completed downloading to your session. Please wait. You are at ' + entry.percent + '%.');
        } else {
            showLocalMediaNotice('The uploaded media ' + filename + ' is not on your client. Ask for it to be re-uploaded if you want to see it.');
        }
        return;
    }
    if (isPresentationAlias()) {
        emitPresentMedia(entry.kind, filename);
    }
    if (entry.kind === 'image') {
        showUploadedImage(entry);
        $('html, body').animate({ scrollTop: $('#stuffedanimalwarcanvas').offset().top }, 500);
    } else {
        loadUploadedVideo(entry, false);
        $('html, body').animate({ scrollTop: $("#jaemzwaredynamicvideoplayer").offset().top }, 500);
    }
}

function showUploadedImage(entry) {
    $('#stuffedanimalwarcanvas').css('background-image', 'url(' + entry.url + ')');
    setBackgroundImage(entry.url);
}

function ensureUploadedVideoOption(entry) {
    let $option = uploadedVideoOption(entry.filename);
    if (!$option.length) {
        $option = $('<option>').val(entry.url).text(entry.filename).attr('data-mediafilename', entry.filename);
        $('#selectvideos').prepend($option);
    }
    return $option;
}

function loadUploadedVideo(entry, startPaused) {
    ensureUploadedVideoOption(entry);
    $('#selectvideos').val(entry.url);
    // No type attribute: let the browser sniff the blob (e.g. .mov/.webm aren't video/mp4)
    $('#jaemzwaredynamicvideosource').attr('src', entry.url).removeAttr('type');
    const videoPlayer = document.getElementById('jaemzwaredynamicvideoplayer');
    videoPlayer.pause();
    videoPlayer.load();
    if (startPaused) {
        updateVideoSyncStatus('CUED: waiting for Presentation Alias to play');
    } else {
        videoPlayer.play().catch(function(err) {
            console.log('Autoplay blocked - user interaction required:', err.message);
        });
    }
}

function emitPresentMedia(kind, filename) {
    socket.emit(presentMediaSocketEvent, {
        MEDIAKIND: kind,
        MEDIAFILENAME: filename,
        CHATCLIENTUSER: $('#chatClientUser').val(),
        PRESENTMEDIASENDERID: mediaControlSenderId
    });
}

// Presentation Alias broadcast an uploaded image/video filename
function onPresentMediaSocketEvent(msg) {
    if (msg.PRESENTMEDIASENDERID === mediaControlSenderId) return; // our own, already applied locally
    if ((msg.CHATCLIENTUSER || '').toLowerCase() !== masterAlias.toLowerCase()) return;
    const filename = msg.MEDIAFILENAME;
    const kind = msg.MEDIAKIND === 'video' ? 'video' : 'image';
    const entry = uploadedMedia.get(filename);

    if (kind === 'video') {
        // This client has it if it's in the SELECT VIDEO dropdown or among the chat thumbnails
        // (both are backed by the same downloaded copy)
        if (entry && entry.status === 'ready') {
            loadUploadedVideo(entry, true);
            return;
        }
    } else if (entry && entry.status === 'ready') {
        showUploadedImage(entry);
        return;
    }
    showUnavailableUploadedMediaNotice(filename, kind, entry);
}

// CLEAR CHAT releases downloaded copies, except the current canvas background image
// and videos that are in the SELECT VIDEO dropdown
function releaseUploadedMediaOnClearChat() {
    const backgroundCss = $('#stuffedanimalwarcanvas').css('background-image') || '';
    uploadedMedia.forEach(function(entry, filename) {
        if (entry.url) {
            if (entry.kind === 'image' && backgroundCss.indexOf(entry.url) !== -1) return;
            if (entry.kind === 'video' && uploadedVideoOption(filename).length) return;
        }
        if (entry.xhr) {
            entry.xhr.onload = null;
            entry.xhr.onerror = null;
            entry.xhr.abort();
            entry.xhr = null;
            confirmMediaDownloaded(filename); // no longer wanted; don't keep the server waiting
        }
        if (entry.url) URL.revokeObjectURL(entry.url);
        uploadedMedia.delete(filename);
    });
}

// Allowed upload types (same list the server enforces): by extension, plus the browser-reported type if any
function mediaUploadExtension(file) {
    const dot = file.name.lastIndexOf('.');
    return dot === -1 ? '' : file.name.slice(dot + 1).toLowerCase();
}

// 'image' or 'video' from the file's extension, or null if it is neither allowed kind
function mediaUploadKindOf(file) {
    const ext = mediaUploadExtension(file);
    if ((mediaUploadTypes.image || []).indexOf(ext) !== -1) return 'image';
    if ((mediaUploadTypes.video || []).indexOf(ext) !== -1) return 'video';
    return null;
}

function mediaUploadTypeProblem(kind, file) {
    const ext = mediaUploadExtension(file);
    if (!kind) {
        return (ext ? '.' + ext : 'That') + ' file type is not supported. Allowed photo types: ' +
            (mediaUploadTypes.image || []).join(', ') + '. Allowed video types: ' + (mediaUploadTypes.video || []).join(', ') + '.';
    }
    const allowed = mediaUploadTypes[kind] || [];
    if (allowed.indexOf(ext) === -1) {
        return (ext ? '.' + ext : 'That') + ' file type is not supported. Allowed ' + kind + ' types: ' + allowed.join(', ') + '.';
    }
    if (file.type && file.type !== 'application/octet-stream' && file.type.indexOf(kind + '/') !== 0) {
        return 'That file is not a valid ' + kind + '.';
    }
    return null;
}

// Limit the file pickers to the allowed types (MIME types too, so phones offer/convert to them)
$(function() {
    const mimeTypes = {
        jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
        mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm'
    };
    const acceptFor = function(kind) {
        const exts = mediaUploadTypes[kind] || [];
        const mimes = exts.map(function(ext) { return mimeTypes[ext]; }).filter(function(m, i, all) { return m && all.indexOf(m) === i; });
        return mimes.concat(exts.map(function(ext) { return '.' + ext; })).join(',');
    };
    $('#mediaFileInput').attr('accept', acceptFor('image') + ',' + acceptFor('video'));
});

// UPLOADING: ask the server for a slot; it answers queued (place in line), granted (token), or rejected
// The single upload form's elements (kind is kept in the signatures for the callers)
function uploadUi(kind) {
    return { form: 'mediaUploadForm', text: 'mediaProgressIndicator', bar: 'mediaProgressBar', fileName: 'mediaFileName' };
}

function setUploadStatus(kind, text, percent) {
    const ui = uploadUi(kind);
    document.getElementById(ui.text).textContent = text;
    if (percent !== undefined) document.getElementById(ui.bar).style.width = percent + '%';
}

function setUploadFormBusy(kind, busy) {
    $('#' + uploadUi(kind).form).find('button[type=submit]').prop('disabled', busy);
    $('#mediaUploadCancel').toggle(busy);
}

// Resets the status line a few seconds after an upload ends; cleared if a new upload starts first
let uploadStatusResetTimer = null;

function endUploadRequest(requestId, succeeded) {
    const request = pendingUploadRequests.get(requestId);
    if (!request) return;
    pendingUploadRequests.delete(requestId);
    setUploadFormBusy(request.kind, false);
    const ui = uploadUi(request.kind);
    clearTimeout(uploadStatusResetTimer);
    uploadStatusResetTimer = setTimeout(function() {
        if (succeeded) {
            document.getElementById(ui.form).reset();
            document.getElementById(ui.fileName).textContent = 'No file selected';
        }
        setUploadStatus(request.kind, 'Ready to upload', 0);
    }, succeeded ? 2000 : 5000);
}

function startMediaUpload(kind, file) {
    const requestId = Date.now().toString(36) + Math.random().toString(36).slice(2);
    pendingUploadRequests.set(requestId, { kind: kind, file: file });
    clearTimeout(uploadStatusResetTimer);
    setUploadFormBusy(kind, true);
    setUploadStatus(kind, 'Requesting upload...', 0);
    socket.emit('mediauploadrequest', { requestId: requestId, kind: kind, size: file.size, mimetype: file.type, filename: file.name });
}

function onMediaUploadQueued(msg) {
    const request = pendingUploadRequests.get(msg.requestId);
    if (!request) return;
    setUploadStatus(request.kind, msg.message || ('server busy processing uploads, you are number ' + msg.position + ' in line'), 0);
}

function onMediaUploadRejected(msg) {
    const request = pendingUploadRequests.get(msg.requestId);
    if (!request) return;
    setUploadStatus(request.kind, msg.message || 'Upload refused', 0);
    endUploadRequest(msg.requestId, false);
}

function onMediaUploadGranted(msg) {
    const request = pendingUploadRequests.get(msg.requestId);
    if (!request) return; // the server releases an unused slot on its own
    const kind = request.kind;
    let alias = $('#chatClientUser').val();
    if (!alias) alias = unspecifiedAlias;

    localUploadFiles.set(msg.token, request.file);
    const formData = new FormData();
    formData.append(kind, request.file);

    const xhr = new XMLHttpRequest();
    request.xhr = xhr;
    request.token = msg.token;
    xhr.upload.onprogress = function(event) {
        if (event.lengthComputable) {
            const percentComplete = (event.loaded / event.total) * 100;
            setUploadStatus(kind, percentComplete.toFixed(0) + '% uploaded', percentComplete);
        }
    };
    xhr.onload = function() {
        if (xhr.status === 200) {
            setUploadStatus(kind, 'Upload complete!', 100);
            endUploadRequest(msg.requestId, true);
        } else {
            localUploadFiles.delete(msg.token);
            let message = 'Upload failed';
            try { message = JSON.parse(xhr.responseText).message || message; } catch (e) { /* not JSON */ }
            console.error(kind + ' upload failed:', xhr.status, message);
            setUploadStatus(kind, message, 0);
            endUploadRequest(msg.requestId, false);
        }
    };
    xhr.onerror = function() {
        localUploadFiles.delete(msg.token);
        setUploadStatus(kind, 'Upload failed', 0);
        endUploadRequest(msg.requestId, false);
    };
    const uploadEvent = kind === 'image' ? chatImageSocketEvent : chatVideoSocketEvent;
    xhr.open('POST', '/' + uploadEvent + '?token=' + encodeURIComponent(msg.token) + '&alias=' + encodeURIComponent(alias), true);
    xhr.send(formData);
}

// Cancel: leave the line, hand back an unused slot, or stop an upload that is sending.
// Aborting the HTTP request makes the server delete the partial file and let the next person in.
function cancelMediaUpload() {
    pendingUploadRequests.forEach(function(request, requestId) {
        socket.emit('mediauploadcancel', { requestId: requestId });
        if (request.xhr) {
            request.xhr.abort();
            if (request.token) localUploadFiles.delete(request.token);
        }
        setUploadStatus(request.kind, 'Upload cancelled', 0);
        endUploadRequest(requestId, false);
    });
}
$('#mediaUploadCancel').on('click', cancelMediaUpload);

// Lost the socket: the server dropped us from the upload queue, so stop waiting
// (an upload already being sent over HTTP keeps going)
function onMediaUploadSocketLost() {
    pendingUploadRequests.forEach(function(request, requestId) {
        if (request.xhr) return;
        setUploadStatus(request.kind, 'Connection lost - please upload again', 0);
        endUploadRequest(requestId, false);
    });
}
