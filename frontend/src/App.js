import React, { useState, useEffect, useRef, useCallback } from "react";
import "./App.css";
import { Button } from "./components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "./components/ui/card";
import { Badge } from "./components/ui/badge";
import { Camera, Smartphone, Monitor, Zap, Wifi } from "lucide-react";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const WS_URL = BACKEND_URL.replace('https://', 'wss://').replace('http://', 'ws://');

// Generate QR Code URL
const generateQRCode = (text) => {
  return `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(text)}`;
};

const App = () => {
  const [roomId, setRoomId] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState('disconnected'); // 'disconnected', 'connecting', 'connected', 'error'
  const [connectionType, setConnectionType] = useState('viewer'); // 'phone' or 'viewer'
  const [detections, setDetections] = useState([]);
  const [mode, setMode] = useState('server'); // 'server' or 'wasm'
  const [metrics, setMetrics] = useState({
    fps: 0,
    latency: 0,
    processedFrames: 0
  });

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const wsRef = useRef(null);
  const peerRef = useRef(null);
  const localStreamRef = useRef(null);
  const frameCountRef = useRef(0);
  const lastFrameTimeRef = useRef(Date.now());

  // Create room
  const createRoom = async () => {
    try {
      const response = await fetch(`${BACKEND_URL}/api/create_room`, {
        method: 'POST'
      });
      const data = await response.json();
      setRoomId(data.room_id);
      connectToSignaling(data.room_id, 'viewer');
    } catch (error) {
      console.error('Error creating room:', error);
    }
  };

  // WebSocket message queue for handling messages before connection is ready
  const messageQueueRef = useRef([]);
  const wsReadyRef = useRef(false);

  // Safe WebSocket send function
  const sendWebSocketMessage = useCallback((ws, message) => {
    if (ws && ws.readyState === WebSocket.OPEN && wsReadyRef.current) {
      try {
        ws.send(JSON.stringify(message));
        return true;
      } catch (error) {
        console.error('Failed to send WebSocket message:', error);
        return false;
      }
    } else {
      // Queue message for later if not ready
      console.log('WebSocket not ready, queueing message:', message.type);
      messageQueueRef.current.push(message);
      return false;
    }
  }, []);

  // Process queued messages once WebSocket is ready
  const processQueuedMessages = useCallback((ws) => {
    if (messageQueueRef.current.length > 0) {
      console.log(`Processing ${messageQueueRef.current.length} queued messages`);
      const messages = [...messageQueueRef.current];
      messageQueueRef.current = [];
      
      messages.forEach((message) => {
        setTimeout(() => {
          sendWebSocketMessage(ws, message);
        }, 100); // Small delay between messages
      });
    }
  }, [sendWebSocketMessage]);

  // Connect to signaling server
  const connectToSignaling = (roomId, type) => {
    const clientId = `${type}_${Date.now()}`;
    const ws = new WebSocket(`${WS_URL}/api/ws/${clientId}`);
    
    // Reset state
    wsReadyRef.current = false;
    messageQueueRef.current = [];
    
    ws.onopen = () => {
      console.log('Connected to signaling server');
      setConnectionStatus('connected');
      wsReadyRef.current = true;
      
      // Send join room message
      sendWebSocketMessage(ws, {
        type: 'join_room',
        room_id: roomId
      });
      
      setConnectionType(type);
      
      // Process any queued messages
      setTimeout(() => processQueuedMessages(ws), 500);
    };

    ws.onmessage = async (event) => {
      try {
        const message = JSON.parse(event.data);
        
        switch (message.type) {
          case 'joined':
            console.log('Joined room:', message.room_id);
            if (type === 'viewer') {
              setupPeerConnection(ws, roomId, false);
            }
            break;
          case 'offer':
            if (type === 'phone') {
              await handleOffer(message.offer, ws, roomId);
            }
            break;
          case 'answer':
            if (peerRef.current) {
              await peerRef.current.setRemoteDescription(new RTCSessionDescription(message.answer));
            }
            break;
          case 'ice_candidate':
            if (peerRef.current && message.candidate) {
              await peerRef.current.addIceCandidate(new RTCIceCandidate(message.candidate));
            }
            break;
        }
      } catch (error) {
        console.error('Error processing WebSocket message:', error);
      }
    };

    ws.onerror = (error) => {
      console.error('WebSocket error:', error);
      setConnectionStatus('error');
    };

    ws.onclose = (event) => {
      console.log('Disconnected from signaling server', event.code, event.reason);
      wsReadyRef.current = false;
      setIsConnected(false);
      setConnectionStatus('disconnected');
    };

    setConnectionStatus('connecting');

    wsRef.current = ws;
  };

  // Setup peer connection
  const setupPeerConnection = (ws, roomId, isInitiator) => {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const success = sendWebSocketMessage(ws, {
          type: 'ice_candidate',
          room_id: roomId,
          candidate: event.candidate
        });
        
        if (success) {
          console.log('ICE candidate sent successfully');
        } else {
          console.log('ICE candidate queued for later delivery');
        }
      }
    };

    pc.ontrack = (event) => {
      console.log('Received remote stream');
      if (videoRef.current) {
        videoRef.current.srcObject = event.streams[0];
        setIsConnected(true);
        startProcessingFrames();
      }
    };

    if (isInitiator) {
      // Phone side - add local stream
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
        .then(stream => {
          localStreamRef.current = stream;
          stream.getTracks().forEach(track => pc.addTrack(track, stream));
          
          // Create offer
          return pc.createOffer();
        })
        .then(offer => {
          return pc.setLocalDescription(offer);
        })
        .then(() => {
          sendWebSocketMessage(ws, {
            type: 'offer',
            room_id: roomId,
            offer: pc.localDescription
          });
        })
        .catch(error => console.error('Error setting up phone stream:', error));
    }

    peerRef.current = pc;
  };

  // Handle incoming offer (phone side)
  const handleOffer = async (offer, ws, roomId) => {
    if (!peerRef.current) {
      setupPeerConnection(ws, roomId, false);
    }

    try {
      await peerRef.current.setRemoteDescription(new RTCSessionDescription(offer));
      
      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: { facingMode: 'environment' }, 
        audio: false 
      });
      
      localStreamRef.current = stream;
      stream.getTracks().forEach(track => peerRef.current.addTrack(track, stream));
      
      const answer = await peerRef.current.createAnswer();
      await peerRef.current.setLocalDescription(answer);
      
      sendWebSocketMessage(ws, {
        type: 'answer',
        room_id: roomId,
        answer: peerRef.current.localDescription
      });
      
      setIsConnected(true);
    } catch (error) {
      console.error('Error handling offer:', error);
    }
  };

  // Helper functions for connection status
  const getConnectionStatusColor = () => {
    switch (connectionStatus) {
      case 'connected': return 'text-green-400';
      case 'connecting': return 'text-yellow-400';
      case 'error': return 'text-red-400';
      default: return 'text-gray-400';
    }
  };

  const getConnectionBadgeClass = () => {
    switch (connectionStatus) {
      case 'connected': return 'bg-green-500';
      case 'connecting': return 'bg-yellow-500';
      case 'error': return 'bg-red-500';
      default: return 'bg-gray-500';
    }
  };

  const getConnectionStatusText = () => {
    switch (connectionStatus) {
      case 'connected': return isConnected ? 'Streaming' : 'Ready';
      case 'connecting': return 'Connecting...';
      case 'error': return 'Error';
      default: return 'Disconnected';
    }
  };

  // Start processing video frames
  const startProcessingFrames = () => {
    const processFrame = () => {
      if (videoRef.current && canvasRef.current && isConnected) {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');

        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          // Set canvas size to match video
          canvas.width = video.videoWidth || 640;
          canvas.height = video.videoHeight || 480;

          // Draw video frame
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

          // Process frame for detection (throttled)
          const now = Date.now();
          if (now - lastFrameTimeRef.current > 100) { // 10 FPS
            processFrameForDetection(canvas, now);
            lastFrameTimeRef.current = now;
          }

          // Draw existing detections
          drawDetections(ctx, canvas.width, canvas.height);
        }
      }
      
      requestAnimationFrame(processFrame);
    };
    
    processFrame();
  };

  // Process frame for object detection
  const processFrameForDetection = async (canvas, captureTs) => {
    try {
      const frameId = `frame_${Date.now()}_${frameCountRef.current++}`;
      
      // Convert canvas to base64
      const imageData = canvas.toDataURL('image/jpeg', 0.8);
      
      if (mode === 'server') {
        // Server-side detection
        const response = await fetch(`${BACKEND_URL}/api/detect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            frame_id: frameId,
            capture_ts: captureTs,
            image_data: imageData
          })
        });
        
        if (response.ok) {
          const result = await response.json();
          const displayTs = Date.now();
          
          setDetections(result.detections);
          
          // Update metrics
          const latency = displayTs - result.capture_ts;
          setMetrics(prev => ({
            ...prev,
            latency,
            processedFrames: prev.processedFrames + 1,
            fps: Math.round(1000 / (displayTs - lastFrameTimeRef.current))
          }));
        }
      } else {
        // WASM mode - TODO: Implement client-side inference
        console.log('WASM mode not implemented yet');
      }
    } catch (error) {
      console.error('Error processing frame:', error);
    }
  };

  // Draw detection overlays
  const drawDetections = (ctx, width, height) => {
    ctx.strokeStyle = '#00ff00';
    ctx.lineWidth = 2;
    ctx.font = '16px Arial';
    ctx.fillStyle = '#00ff00';

    detections.forEach(detection => {
      const x = detection.xmin * width;
      const y = detection.ymin * height;
      const w = (detection.xmax - detection.xmin) * width;
      const h = (detection.ymax - detection.ymin) * height;

      // Draw bounding box
      ctx.strokeRect(x, y, w, h);
      
      // Draw label
      const label = `${detection.label} (${(detection.score * 100).toFixed(1)}%)`;
      ctx.fillText(label, x, y - 5);
    });
  };

  // Join room from URL parameter
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const roomParam = urlParams.get('room');
    const typeParam = urlParams.get('type');
    
    if (roomParam && typeParam) {
      setRoomId(roomParam);
      connectToSignaling(roomParam, typeParam);
      
      if (typeParam === 'phone') {
        // Auto-setup for phone connection
        setTimeout(() => {
          setupPeerConnection(wsRef.current, roomParam, true);
        }, 1000);
      }
    }
  }, []);

  const phoneUrl = roomId ? `${window.location.origin}?room=${roomId}&type=phone` : '';

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-blue-900 to-slate-800">
      <div className="container mx-auto px-4 py-8">
        {/* Header */}
        <div className="text-center mb-8">
          <h1 className="text-4xl font-bold text-white mb-2 flex items-center justify-center gap-3">
            <Camera className="text-blue-400" />
            Real-time Object Detection
          </h1>
          <p className="text-slate-300">WebRTC + YOLOv5n powered detection system</p>
        </div>

        {/* Mode Selection */}
        <div className="flex justify-center mb-6">
          <div className="flex bg-slate-800 rounded-lg p-1">
            <Button
              variant={mode === 'server' ? 'default' : 'ghost'}
              onClick={() => setMode('server')}
              className="flex items-center gap-2"
            >
              <Monitor className="w-4 h-4" />
              Server Mode
            </Button>
            <Button
              variant={mode === 'wasm' ? 'default' : 'ghost'}
              onClick={() => setMode('wasm')}
              className="flex items-center gap-2"
            >
              <Zap className="w-4 h-4" />
              WASM Mode
            </Button>
          </div>
        </div>

        {/* Main Content */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Video Stream */}
          <div className="lg:col-span-2">
            <Card className="bg-slate-800/50 border-slate-700">
              <CardHeader>
                <CardTitle className="text-white flex items-center gap-2">
                  <Wifi className={`${getConnectionStatusColor()}`} />
                  Live Stream 
                  <Badge variant="secondary" className={`${getConnectionBadgeClass()}`}>
                    {getConnectionStatusText()}
                  </Badge>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="relative bg-black rounded-lg overflow-hidden">
                  <video
                    ref={videoRef}
                    autoPlay
                    muted
                    className="w-full h-auto max-h-96 object-contain"
                  />
                  <canvas
                    ref={canvasRef}
                    className="absolute top-0 left-0 w-full h-full pointer-events-none"
                  />
                  {!isConnected && (
                    <div className="absolute inset-0 flex items-center justify-center">
                      <p className="text-slate-400">Waiting for phone connection...</p>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Control Panel */}
          <div className="space-y-6">
            {/* Room Setup */}
            <Card className="bg-slate-800/50 border-slate-700">
              <CardHeader>
                <CardTitle className="text-white">Room Setup</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {!roomId ? (
                  <Button onClick={createRoom} className="w-full">
                    Create Room
                  </Button>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <p className="text-slate-300 text-sm mb-2">Room ID:</p>
                      <code className="bg-slate-700 text-green-400 px-2 py-1 rounded text-sm">
                        {roomId}
                      </code>
                    </div>
                    
                    <div>
                      <p className="text-slate-300 text-sm mb-2">Phone QR Code:</p>
                      <img 
                        src={generateQRCode(phoneUrl)} 
                        alt="QR Code"
                        className="w-32 h-32 mx-auto bg-white rounded"
                      />
                    </div>
                    
                    <div>
                      <p className="text-slate-300 text-sm mb-2">Or visit:</p>
                      <a 
                        href={phoneUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-400 hover:text-blue-300 text-xs break-all"
                      >
                        {phoneUrl}
                      </a>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Metrics */}
            <Card className="bg-slate-800/50 border-slate-700">
              <CardHeader>
                <CardTitle className="text-white">Performance Metrics</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  <div className="flex justify-between">
                    <span className="text-slate-300">FPS:</span>
                    <span className="text-green-400">{metrics.fps}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-300">Latency:</span>
                    <span className="text-green-400">{metrics.latency}ms</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-300">Frames:</span>
                    <span className="text-green-400">{metrics.processedFrames}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-300">Mode:</span>
                    <span className="text-blue-400">{mode.toUpperCase()}</span>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Detections */}
            <Card className="bg-slate-800/50 border-slate-700">
              <CardHeader>
                <CardTitle className="text-white">Live Detections</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2 max-h-32 overflow-y-auto">
                  {detections.length > 0 ? (
                    detections.map((detection, index) => (
                      <div key={index} className="flex justify-between items-center">
                        <span className="text-slate-300">{detection.label}</span>
                        <Badge variant="secondary" className="bg-green-500">
                          {(detection.score * 100).toFixed(1)}%
                        </Badge>
                      </div>
                    ))
                  ) : (
                    <p className="text-slate-400 text-sm">No objects detected</p>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </div>

        {/* Instructions */}
        <Card className="mt-8 bg-slate-800/30 border-slate-700">
          <CardHeader>
            <CardTitle className="text-white flex items-center gap-2">
              <Smartphone className="text-blue-400" />
              How to Connect Your Phone
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-slate-300">
              <div className="text-center">
                <div className="text-2xl mb-2">1️⃣</div>
                <p>Create a room and scan the QR code with your phone</p>
              </div>
              <div className="text-center">
                <div className="text-2xl mb-2">2️⃣</div>
                <p>Allow camera access when prompted</p>
              </div>
              <div className="text-center">
                <div className="text-2xl mb-2">3️⃣</div>
                <p>Point camera at objects to see real-time detection</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default App;