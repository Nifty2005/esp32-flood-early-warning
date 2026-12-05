# ESP32 Smart Flood Early Warning System (v2)

A real-time IoT flood monitoring platform powered by a 32-pin ESP32 microcontroller, Firebase Realtime Database, and a responsive web dashboard hosted on GitHub Pages.

## Hardware Sensors & Wiring (32-Pin ESP32)

| Component | Sensor Pin | ESP32 Pin | Notes |
| :--- | :--- | :--- | :--- |
| **HY-SRF05 Ultrasonic** | VCC | VIN (5V) | Requires 5V |
| | GND | GND | Common ground |
| | TRIG | GPIO 5 | Output |
| | ECHO | GPIO 18 | **Use 1kΩ / 2kΩ voltage divider (5V -> 3.33V)** |
| | OUT | *(unconnected)* | Leave open for standard 2-pin mode |
| **LM393 Rain Sensor Module** | VCC | 3V3 | Safe 3.3V logic |
| | GND | GND | Common ground |
| | AO | GPIO 34 | Analog rain intensity (ADC1_CH6) |
| **Analog Water Sensor** | + (VCC) | 3V3 | Safe 3.3V logic (no divider needed) |
| | - (GND) | GND | Common ground |
| | S (Signal) | GPIO 35 | Analog submersion level (ADC1_CH7) |
| **5V Active Buzzer (Optional)** | Base | GPIO 4 | Via 1kΩ resistor to NPN transistor |

## 1. Test Immediately (Simulation Mode)

Unzip the project and double-click `index.html` in any browser. Because `firebase-config.js` starts with placeholders, **Simulation Mode** activates automatically so you can test the charts, thresholds, and critical alert banner right away.

## 2. Deploy to GitHub Pages

1. Create a new **Public** repository on GitHub (e.g., `esp32-flood-early-warning`).
2. Upload all files inside this folder so `index.html` sits at the repository root.
3. Go to **Settings -> Pages -> Build and deployment**.
4. Select **Deploy from a branch**, choose `main` and `/ (root)`, and click **Save**.
5. Wait 1–2 minutes for your public `https://<username>.github.io/esp32-flood-early-warning/` link to go live.

## 3. Connect Firebase Realtime Database (When Ready)

1. Create a Firebase project at [console.firebase.google.com](https://console.firebase.google.com/).
2. Enable **Realtime Database** and **Authentication (Email/Password)**.
3. Add a dedicated user for your ESP32 and copy its **User UID**.
4. Paste these **Realtime Database Rules** (replace `PASTE_YOUR_ESP32_UID_HERE`):

```json
{
  "rules": {
    "flood_monitor": {
      ".read": true,
      ".write": "auth != null && auth.uid === 'PASTE_YOUR_ESP32_UID_HERE'"
    }
  }
}
```

5. Register a Web App in Firebase Project Settings and paste your config into `firebase-config.js`.

## 4. Flash the ESP32 Firmware

1. Open `firmware/esp32_flood_monitor.ino` in Arduino IDE.
2. Install the **Firebase ESP Client** library (by Mobizt) from Library Manager.
3. Copy `firmware/secrets.h.example` to `firmware/secrets.h` and fill in your Wi-Fi and Firebase credentials.
4. Select your 32-pin ESP32 board and COM port, then click **Upload**.
