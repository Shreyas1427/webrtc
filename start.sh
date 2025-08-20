#!/bin/bash

# Real-time Object Detection System Startup Script

set -e

# Configuration
MODE=${MODE:-server}  # server or wasm
PORT=${PORT:-8000}
USE_GPU=${USE_GPU:-false}
NUM_THREADS=${NUM_THREADS:-4}
MODEL_PATH=${MODEL_PATH:-models/yolov5n.onnx}
NGROK_ENABLED=${NGROK_ENABLED:-false}

echo "🚀 Starting Real-time Object Detection System"
echo "=============================================="
echo "Mode: $MODE"
echo "Port: $PORT" 
echo "GPU: $USE_GPU"
echo "Threads: $NUM_THREADS"
echo "Model: $MODEL_PATH"
echo ""

# Check if model exists, download if needed
if [ ! -f "$MODEL_PATH" ]; then
    echo "📥 Downloading YOLOv5n model..."
    mkdir -p models
    
    # Download pre-trained YOLOv5n ONNX model
    if command -v wget &> /dev/null; then
        wget -q -O "$MODEL_PATH" "https://github.com/ultralytics/yolov5/releases/download/v7.0/yolov5n.onnx"
    elif command -v curl &> /dev/null; then
        curl -s -L -o "$MODEL_PATH" "https://github.com/ultralytics/yolov5/releases/download/v7.0/yolov5n.onnx"
    else
        echo "❌ Neither wget nor curl found. Please install one of them or manually download the model."
        exit 1
    fi
    
    if [ -f "$MODEL_PATH" ]; then
        echo "✅ Model downloaded successfully"
    else
        echo "❌ Failed to download model"
        exit 1
    fi
fi

# Set environment variables
export MODEL_PATH="$MODEL_PATH"
export DEVICE=$([ "$USE_GPU" = "true" ] && echo "cuda" || echo "cpu")
export NUM_THREADS="$NUM_THREADS"
export MODE="$MODE"

# Start with Docker Compose
if [ -f "docker-compose.yml" ]; then
    echo "🐳 Starting with Docker Compose..."
    
    if [ "$MODE" = "dev" ]; then
        docker-compose --profile dev up --build
    else
        docker-compose up --build
    fi
    
elif [ -f "Dockerfile" ]; then
    echo "🐳 Starting with Docker..."
    
    # Build the image
    docker build -t realtime-detection:latest .
    
    # Run the container
    docker run -d \
        --name realtime-detection \
        -p $PORT:8000 \
        -e MODEL_PATH="$MODEL_PATH" \
        -e DEVICE="$DEVICE" \
        -e NUM_THREADS="$NUM_THREADS" \
        -e MODE="$MODE" \
        -v $(pwd)/models:/app/models \
        -v $(pwd)/exports:/app/exports \
        realtime-detection:latest
    
    echo "✅ Container started successfully"
    echo "🌐 Access the application at: http://localhost:$PORT"
    
else
    echo "🐍 Starting directly with Python..."
    
    # Check if virtual environment exists
    if [ ! -d "venv" ] && [ ! -d ".venv" ]; then
        echo "📦 Creating virtual environment..."
        python -m venv venv
    fi
    
    # Activate virtual environment
    if [ -d "venv" ]; then
        source venv/bin/activate
    elif [ -d ".venv" ]; then
        source .venv/bin/activate
    fi
    
    # Install dependencies
    echo "📦 Installing dependencies..."
    pip install -r backend/requirements.txt
    
    # Start the server
    echo "🌐 Starting server on http://localhost:$PORT"
    cd backend && python -m uvicorn main:app --host 0.0.0.0 --port $PORT --reload
fi

# Setup ngrok tunnel if requested
if [ "$NGROK_ENABLED" = "true" ]; then
    echo "🌐 Setting up ngrok tunnel..."
    
    if command -v ngrok &> /dev/null; then
        echo "Starting ngrok tunnel on port $PORT..."
        ngrok http $PORT --log=stdout > ngrok.log 2>&1 &
        
        # Wait for ngrok to start
        sleep 3
        
        # Extract the public URL
        NGROK_URL=$(curl -s localhost:4040/api/tunnels | grep -o 'https://[^"]*\.ngrok-free\.app')
        if [ ! -z "$NGROK_URL" ]; then
            echo "📱 Phone access URL: $NGROK_URL"
            echo "📱 QR Code generator: https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=$NGROK_URL"
        fi
    else
        echo "⚠️  ngrok not found. Install it for phone access: https://ngrok.com/"
    fi
fi

echo ""
echo "✅ System is ready!"
echo "📱 For phone connection:"
echo "   1. Create a room in the web interface"
echo "   2. Scan the QR code with your phone"
echo "   3. Allow camera access"
echo "   4. Point camera at objects to see detections"
echo ""