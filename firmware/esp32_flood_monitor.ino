/*
 * ESP32 Smart Flood Early Warning System — Firmware (v2)
 * Target: 32-Pin ESP32 Dev Module (Arduino IDE)
 * Required Library: "Firebase ESP Client" by Mobizt
 *
 * Sensors & Pinout (3.3V Logic Safe):
 * - HY-SRF05 Ultrasonic Sensor :
 *     VCC  -> VIN (5V)
 *     GND  -> GND
 *     TRIG -> GPIO 5
 *     ECHO -> GPIO 18 (MUST use 1k/2k voltage divider: 5V -> 3.33V)
 *     OUT  -> Leave unconnected (standard 2-pin mode)
 * - Rain Sensor Module (LM393 Water Detection Board) :
 *     VCC  -> 3V3 (safe 3.3V output)
 *     GND  -> GND
 *     AO   -> GPIO 34 (ADC1_CH6)
 *     DO   -> Optional (not required when reading AO)
 * - Analog Water Sensor (Surface Water Depth / Contact) :
 *     +    -> 3V3 (safe 3.3V output — no voltage divider needed)
 *     -    -> GND
 *     S    -> GPIO 35 (ADC1_CH7)
 * - 5V Active Buzzer (Optional) :
 *     Base -> GPIO 4 (via 1k resistor to NPN TO-92 transistor)
 */

#include <WiFi.h>
#include <Firebase_ESP_Client.h>
#include "addons/TokenHelper.h"
#include "addons/RTDBHelper.h"
#include "secrets.h"  // Copy secrets.h.example -> secrets.h and add your credentials

// Pin Definitions
const int TRIG_PIN         = 5;
const int ECHO_PIN         = 18;
const int RAIN_PIN         = 34; // LM393 AO (ADC1_CH6)
const int WATER_SENSOR_PIN = 35; // Water Sensor S (ADC1_CH7)
const int BUZZER_PIN       = 4;

// Calibration & Flood Thresholds
const float SENSOR_HEIGHT_CM     = 200.0; // Distance from HY-SRF05 to dry ground/bottom
const float WARNING_LEVEL_CM     = 100.0;
const float CRITICAL_LEVEL_CM    = 150.0;
const int   WATER_SENSOR_MAX_ADC = 2800;  // Typical max ADC at 3.3V when fully submerged (adjust after testing)

// Intervals (ms)
const unsigned long LIVE_INTERVAL    = 5000;
const unsigned long HISTORY_INTERVAL = 60000;

FirebaseData fbdo;
FirebaseAuth auth;
FirebaseConfig config;

unsigned long lastLiveSend    = 0;
unsigned long lastHistorySend = 0;

void setup() {
  Serial.begin(115200);

  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to Wi-Fi");
  while (WiFi.status() != WL_CONNECTED) {
    Serial.print(".");
    delay(300);
  }
  Serial.println("\nWi-Fi Connected! IP: " + WiFi.localIP().toString());

  config.api_key = API_KEY;
  config.database_url = DATABASE_URL;
  auth.user.email = USER_EMAIL;
  auth.user.password = USER_PASSWORD;
  config.token_status_callback = tokenStatusCallback;

  Firebase.begin(&config, &auth);
  Firebase.reconnectWiFi(true);
}

void loop() {
  unsigned long now = millis();

  if (Firebase.ready() && (now - lastLiveSend >= LIVE_INTERVAL || lastLiveSend == 0)) {
    lastLiveSend = now;

    // 1. HY-SRF05 Ultrasonic Water Level
    digitalWrite(TRIG_PIN, LOW);
    delayMicroseconds(2);
    digitalWrite(TRIG_PIN, HIGH);
    delayMicroseconds(10);
    digitalWrite(TRIG_PIN, LOW);

    long duration = pulseIn(ECHO_PIN, HIGH, 30000);
    bool ultrasonic_ok = (duration > 0);
    float distance_cm = 0.0;
    float water_level_cm = 0.0;

    if (ultrasonic_ok) {
      distance_cm = duration * 0.034 / 2.0;
      water_level_cm = max(0.0f, SENSOR_HEIGHT_CM - distance_cm);
    }

    // 2. LM393 Rain Sensor Module (Lower AO = more rain on plate)
    int rain_raw = analogRead(RAIN_PIN);
    String rain_status = (rain_raw < 2000) ? "Raining" : "Clear";

    // 3. Analog Water Sensor (Higher ADC = more water touching copper traces)
    int water_sensor_raw = analogRead(WATER_SENSOR_PIN);
    int water_sensor_pct = constrain(map(water_sensor_raw, 0, WATER_SENSOR_MAX_ADC, 0, 100), 0, 100);
    String water_sensor_status = "Dry";
    if (water_sensor_pct >= 75) {
      water_sensor_status = "Submerged";
    } else if (water_sensor_pct >= 25) {
      water_sensor_status = "Damp / Rising";
    }

    // 4. Flood Risk & Buzzer Control
    String flood_status = "NORMAL";
    bool buzzer_active = false;
    if (water_level_cm >= CRITICAL_LEVEL_CM || water_sensor_pct >= 80) {
      flood_status = "CRITICAL";
      buzzer_active = true;
    } else if (water_level_cm >= WARNING_LEVEL_CM || water_sensor_pct >= 40) {
      flood_status = "WARNING";
    }
    digitalWrite(BUZZER_PIN, buzzer_active ? HIGH : LOW);

    // 5. Push Live Telemetry
    FirebaseJson currentJson;
    currentJson.set("water_level_cm", water_level_cm);
    currentJson.set("distance_cm", distance_cm);
    currentJson.set("rain_raw", rain_raw);
    currentJson.set("rain_status", rain_status);
    currentJson.set("water_sensor_raw", water_sensor_raw);
    currentJson.set("water_sensor_pct", water_sensor_pct);
    currentJson.set("water_sensor_status", water_sensor_status);
    currentJson.set("flood_status", flood_status);
    currentJson.set("buzzer_active", buzzer_active);
    currentJson.set("ultrasonic_ok", ultrasonic_ok);
    currentJson.set("last_updated/.sv", "timestamp");

    if (Firebase.RTDB.setJSON(&fbdo, "/flood_monitor/current", &currentJson)) {
      Serial.println("[OK] Live reading pushed to Firebase.");
    } else {
      Serial.println("[ERR] Live push failed: " + fbdo.errorReason());
    }

    // 6. Push Historical Entry Every 60 Seconds
    if (now - lastHistorySend >= HISTORY_INTERVAL || lastHistorySend == 0) {
      lastHistorySend = now;

      FirebaseJson histJson;
      histJson.set("water_level_cm", water_level_cm);
      histJson.set("water_sensor_pct", water_sensor_pct);
      histJson.set("rain_status", rain_status);
      histJson.set("flood_status", flood_status);
      histJson.set("timestamp/.sv", "timestamp");

      if (Firebase.RTDB.pushJSON(&fbdo, "/flood_monitor/history", &histJson)) {
        Serial.println("[OK] History snapshot logged.");
      } else {
        Serial.println("[ERR] History push failed: " + fbdo.errorReason());
      }
    }
  }
}
