from fastapi import FastAPI, APIRouter, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
import json
import asyncio
from pathlib import Path
from pydantic import BaseModel, Field
from typing import List, Dict, Any
import uuid
from datetime import datetime, timezone
import time

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

# Create the main app without a prefix
app = FastAPI()

# Create a router with the /api prefix
api_router = APIRouter(prefix="/api")

# WebSocket connection manager for signaling
class ConnectionManager:
    def __init__(self):
        self.active_connections: Dict[str, WebSocket] = {}
        self.rooms: Dict[str, List[str]] = {}

    async def connect(self, websocket: WebSocket, client_id: str):
        await websocket.accept()
        self.active_connections[client_id] = websocket

    def disconnect(self, client_id: str):
        if client_id in self.active_connections:
            del self.active_connections[client_id]
        # Remove from rooms
        for room_id in list(self.rooms.keys()):
            if client_id in self.rooms[room_id]:
                self.rooms[room_id].remove(client_id)
                if not self.rooms[room_id]:
                    del self.rooms[room_id]

    async def send_personal_message(self, message: str, client_id: str):
        if client_id in self.active_connections:
            await self.active_connections[client_id].send_text(message)

    async def broadcast_to_room(self, message: str, room_id: str, sender_id: str = None):
        if room_id in self.rooms:
            for client_id in self.rooms[room_id]:
                if client_id != sender_id and client_id in self.active_connections:
                    await self.active_connections[client_id].send_text(message)

    def join_room(self, client_id: str, room_id: str):
        if room_id not in self.rooms:
            self.rooms[room_id] = []
        if client_id not in self.rooms[room_id]:
            self.rooms[room_id].append(client_id)

manager = ConnectionManager()

# Models for object detection
class Detection(BaseModel):
    label: str
    score: float
    xmin: float
    ymin: float
    xmax: float
    ymax: float

class DetectionResult(BaseModel):
    frame_id: str
    capture_ts: int
    recv_ts: int
    inference_ts: int
    detections: List[Detection]

class FrameData(BaseModel):
    frame_id: str
    capture_ts: int
    image_data: str  # base64 encoded

# Define Models
class StatusCheck(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    client_name: str
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class StatusCheckCreate(BaseModel):
    client_name: str

# WebRTC Signaling WebSocket
@app.websocket("/api/ws/{client_id}")
async def websocket_endpoint(websocket: WebSocket, client_id: str):
    await manager.connect(websocket, client_id)
    try:
        while True:
            data = await websocket.receive_text()
            message = json.loads(data)
            
            if message["type"] == "join_room":
                room_id = message["room_id"]
                manager.join_room(client_id, room_id)
                await manager.send_personal_message(
                    json.dumps({"type": "joined", "room_id": room_id}), 
                    client_id
                )
            elif message["type"] == "offer":
                room_id = message["room_id"]
                await manager.broadcast_to_room(
                    json.dumps({
                        "type": "offer",
                        "offer": message["offer"],
                        "sender": client_id
                    }),
                    room_id,
                    client_id
                )
            elif message["type"] == "answer":
                room_id = message["room_id"]
                await manager.broadcast_to_room(
                    json.dumps({
                        "type": "answer",
                        "answer": message["answer"],
                        "sender": client_id
                    }),
                    room_id,
                    client_id
                )
            elif message["type"] == "ice_candidate":
                room_id = message["room_id"]
                await manager.broadcast_to_room(
                    json.dumps({
                        "type": "ice_candidate",
                        "candidate": message["candidate"],
                        "sender": client_id
                    }),
                    room_id,
                    client_id
                )
                
    except WebSocketDisconnect:
        manager.disconnect(client_id)

# Object Detection endpoint (server mode)
@api_router.post("/detect", response_model=DetectionResult)
async def detect_objects(frame_data: FrameData):
    """Process frame for object detection - server mode"""
    recv_ts = int(time.time() * 1000)
    
    # Mock object detection processing
    inference_start = int(time.time() * 1000)
    
    # Simulate processing time (20-50ms for real-time performance)
    await asyncio.sleep(0.03)  # 30ms processing time
    
    inference_ts = int(time.time() * 1000)
    
    # Generate mock detections based on frame_id for consistency
    import hashlib
    hash_seed = int(hashlib.md5(frame_data.frame_id.encode()).hexdigest()[:8], 16)
    import random
    random.seed(hash_seed)
    
    # Generate 0-3 random detections
    num_detections = random.randint(0, 3)
    mock_detections = []
    
    classes = ["person", "car", "dog", "cat", "bicycle"]
    
    for i in range(num_detections):
        # Generate random but consistent bounding boxes
        xmin = random.uniform(0.1, 0.5)
        ymin = random.uniform(0.1, 0.5)
        width = random.uniform(0.1, 0.4)
        height = random.uniform(0.1, 0.4)
        xmax = min(xmin + width, 0.9)
        ymax = min(ymin + height, 0.9)
        
        detection = Detection(
            label=random.choice(classes),
            score=random.uniform(0.6, 0.95),
            xmin=xmin,
            ymin=ymin,
            xmax=xmax,
            ymax=ymax
        )
        mock_detections.append(detection)
    
    result = DetectionResult(
        frame_id=frame_data.frame_id,
        capture_ts=frame_data.capture_ts,
        recv_ts=recv_ts,
        inference_ts=inference_ts,
        detections=mock_detections
    )
    
    return result

# Room generation
@api_router.post("/create_room")
async def create_room():
    room_id = str(uuid.uuid4())[:8]
    return {"room_id": room_id}

# Add your existing routes
@api_router.get("/")
async def root():
    return {"message": "Real-time Object Detection API"}

@api_router.post("/status", response_model=StatusCheck)
async def create_status_check(input: StatusCheckCreate):
    status_dict = input.dict()
    status_obj = StatusCheck(**status_dict)
    _ = await db.status_checks.insert_one(status_obj.dict())
    return status_obj

@api_router.get("/status", response_model=List[StatusCheck])
async def get_status_checks():
    status_checks = await db.status_checks.find().to_list(1000)
    return [StatusCheck(**status_check) for status_check in status_checks]

# Include the router in the main app
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()