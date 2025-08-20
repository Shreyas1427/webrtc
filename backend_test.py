import requests
import json
import sys
import time
import base64
from datetime import datetime
import websocket
import threading

class ObjectDetectionAPITester:
    def __init__(self, base_url="https://realtime-objdetect.preview.emergentagent.com"):
        self.base_url = base_url
        self.tests_run = 0
        self.tests_passed = 0
        self.ws_messages = []
        self.ws_connected = False

    def run_test(self, name, method, endpoint, expected_status, data=None, headers=None):
        """Run a single API test"""
        url = f"{self.base_url}/{endpoint}"
        if headers is None:
            headers = {'Content-Type': 'application/json'}

        self.tests_run += 1
        print(f"\n🔍 Testing {name}...")
        print(f"   URL: {url}")
        
        try:
            if method == 'GET':
                response = requests.get(url, headers=headers, timeout=10)
            elif method == 'POST':
                response = requests.post(url, json=data, headers=headers, timeout=10)

            success = response.status_code == expected_status
            if success:
                self.tests_passed += 1
                print(f"✅ Passed - Status: {response.status_code}")
                try:
                    response_data = response.json()
                    print(f"   Response: {json.dumps(response_data, indent=2)[:200]}...")
                    return True, response_data
                except:
                    return True, response.text
            else:
                print(f"❌ Failed - Expected {expected_status}, got {response.status_code}")
                print(f"   Response: {response.text[:200]}...")
                return False, {}

        except Exception as e:
            print(f"❌ Failed - Error: {str(e)}")
            return False, {}

    def test_root_endpoint(self):
        """Test the root API endpoint"""
        return self.run_test(
            "Root API Endpoint",
            "GET",
            "api/",
            200
        )

    def test_create_room(self):
        """Test room creation"""
        success, response = self.run_test(
            "Create Room",
            "POST",
            "api/create_room",
            200
        )
        if success and 'room_id' in response:
            print(f"   Room ID: {response['room_id']}")
            return response['room_id']
        return None

    def test_object_detection(self):
        """Test the mock object detection endpoint"""
        # Create a simple base64 encoded test image (1x1 pixel)
        test_image_data = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwA/8A8A"
        
        frame_data = {
            "frame_id": f"test_frame_{int(time.time() * 1000)}",
            "capture_ts": int(time.time() * 1000),
            "image_data": test_image_data
        }

        success, response = self.run_test(
            "Object Detection",
            "POST",
            "api/detect",
            200,
            data=frame_data
        )
        
        if success:
            # Validate response structure
            required_fields = ['frame_id', 'capture_ts', 'recv_ts', 'inference_ts', 'detections']
            for field in required_fields:
                if field not in response:
                    print(f"❌ Missing field in response: {field}")
                    return False
            
            print(f"   Detections found: {len(response['detections'])}")
            if response['detections']:
                for i, detection in enumerate(response['detections']):
                    print(f"   Detection {i+1}: {detection['label']} ({detection['score']:.2f})")
            
            # Check timing
            latency = response['inference_ts'] - response['recv_ts']
            print(f"   Processing latency: {latency}ms")
            
            return True
        return False

    def test_status_endpoints(self):
        """Test status check endpoints"""
        # Test creating a status check
        status_data = {
            "client_name": f"test_client_{int(time.time())}"
        }
        
        success, response = self.run_test(
            "Create Status Check",
            "POST",
            "api/status",
            200,
            data=status_data
        )
        
        if not success:
            return False
        
        # Test getting status checks
        success, response = self.run_test(
            "Get Status Checks",
            "GET",
            "api/status",
            200
        )
        
        if success and isinstance(response, list):
            print(f"   Found {len(response)} status checks")
            return True
        return False

    def test_websocket_connection(self, room_id):
        """Test WebSocket signaling connection"""
        print(f"\n🔍 Testing WebSocket Connection...")
        
        ws_url = self.base_url.replace('https://', 'wss://').replace('http://', 'ws://')
        client_id = f"test_client_{int(time.time())}"
        full_ws_url = f"{ws_url}/api/ws/{client_id}"
        
        print(f"   WebSocket URL: {full_ws_url}")
        
        def on_message(ws, message):
            print(f"   📨 Received: {message}")
            self.ws_messages.append(json.loads(message))

        def on_error(ws, error):
            print(f"   ❌ WebSocket Error: {error}")

        def on_close(ws, close_status_code, close_msg):
            print(f"   🔌 WebSocket Closed: {close_status_code}")
            self.ws_connected = False

        def on_open(ws):
            print(f"   ✅ WebSocket Connected")
            self.ws_connected = True
            
            # Test joining a room
            join_message = {
                "type": "join_room",
                "room_id": room_id
            }
            ws.send(json.dumps(join_message))
            print(f"   📤 Sent join room message")
            
            # Test sending an offer
            time.sleep(1)
            offer_message = {
                "type": "offer",
                "room_id": room_id,
                "offer": {
                    "type": "offer",
                    "sdp": "test_sdp_data"
                }
            }
            ws.send(json.dumps(offer_message))
            print(f"   📤 Sent offer message")

        try:
            ws = websocket.WebSocketApp(full_ws_url,
                                      on_open=on_open,
                                      on_message=on_message,
                                      on_error=on_error,
                                      on_close=on_close)
            
            # Run WebSocket in a separate thread
            ws_thread = threading.Thread(target=ws.run_forever)
            ws_thread.daemon = True
            ws_thread.start()
            
            # Wait for connection and messages
            time.sleep(3)
            
            if self.ws_connected:
                self.tests_passed += 1
                print(f"   ✅ WebSocket test passed - Received {len(self.ws_messages)} messages")
                return True
            else:
                print(f"   ❌ WebSocket connection failed")
                return False
                
        except Exception as e:
            print(f"   ❌ WebSocket test failed: {str(e)}")
            return False
        finally:
            self.tests_run += 1

def main():
    print("🚀 Starting Real-time Object Detection API Tests")
    print("=" * 60)
    
    tester = ObjectDetectionAPITester()
    
    # Test basic API endpoints
    print("\n📡 Testing Basic API Endpoints")
    print("-" * 40)
    
    # Test root endpoint
    tester.test_root_endpoint()
    
    # Test room creation
    room_id = tester.test_create_room()
    if not room_id:
        print("❌ Room creation failed, skipping WebSocket tests")
        room_id = "test_room_123"  # Use fallback for other tests
    
    # Test object detection
    tester.test_object_detection()
    
    # Test status endpoints
    tester.test_status_endpoints()
    
    # Test WebSocket signaling
    print("\n🔌 Testing WebSocket Signaling")
    print("-" * 40)
    tester.test_websocket_connection(room_id)
    
    # Print final results
    print("\n" + "=" * 60)
    print(f"📊 Test Results: {tester.tests_passed}/{tester.tests_run} tests passed")
    
    if tester.tests_passed == tester.tests_run:
        print("🎉 All tests passed!")
        return 0
    else:
        print("⚠️  Some tests failed - check the logs above")
        return 1

if __name__ == "__main__":
    sys.exit(main())