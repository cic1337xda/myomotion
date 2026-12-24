<p align="center">
  <img src="logo.svg" width="120" height="120" alt="Logo MyoMotion" />
</p>

<h1 align="center">MyoMotion</h1>

<p align="center">
  <b>Platform Rehabilitasi Kinematik Anggota Atas &amp; Bioumpan Balik sEMG MyoWare 2.0</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/MCU-ESP32%20DevKit-blue?style=flat-square" alt="ESP32" />
  <img src="https://img.shields.io/badge/IMU-Dual%20BNO055%206--DoF-0A84FF?style=flat-square" alt="Dual BNO055" />
  <img src="https://img.shields.io/badge/sEMG-MyoWare%202.0%20(12--bit)-34C759?style=flat-square" alt="MyoWare 2.0" />
  <img src="https://img.shields.io/badge/Backend-FastAPI%20%2B%20PostgreSQL-009688?style=flat-square" alt="FastAPI" />
  <img src="https://img.shields.io/badge/Transport-Mosquitto%20MQTT%20%2B%20WS-660066?style=flat-square" alt="MQTT" />
  <img src="https://img.shields.io/badge/Deploy-Docker%20Compose-2496ED?style=flat-square" alt="Docker" />
</p>

> **MyoMotion** ialah platform rehabilitasi neuromuskular dan biomekanik klinikal hujung-ke-hujung yang memantau julat pergerakan (*Range of Motion*) **Elbow Curl (Biceps)** dan **Wrist Curl (Forearm)** menggunakan dwi-sensor IMU 6-DoF bebas gangguan magnet bersama bioumpan balik elektromiografi permukaan (**MyoWare 2.0 %MVC**) secara masa nyata.

---

## 📑 Language Options / Pilihan Bahasa
* 🇬🇧 **[English Documentation](README.md)**
* 🇲🇾 **[Dokumentasi Bahasa Melayu (Semasa)](README_MY.md)**

---

## 🏗️ Seni Bina Sistem Aras Tinggi

```text
+----------------------------------+         MQTT (20 Hz JSON + LWT)         +---------------------------+
|      Nod Boleh Pakai ESP32       | ========================================> |  Broker Eclipse Mosquitto |
|  - BNO055 #1 (I2C Bus 0: 21/22)  |                                           |  TCP: 1883 / WS: 9001     |
|  - BNO055 #2 (I2C Bus 1: 18/19)  | <======================================== |  LWT: myomotion/status/+  |
|  - MyoWare 2.0 ENV (GPIO 32 ADC) |        Arahan (mode/tare/cal)             +-------------+-------------+
+----------------------------------+                                                         |
                                                                               Klien         |
                                                                               Paho-MQTT     v
+----------------------------------+       WebSocket (/ws/telemetry)           +---------------------------+
|   Papan Pemuka Studio 3D Web     | <======================================== |  Enjin Backend FastAPI    |
|  - Lengan & Pergelangan 3D WebGL |                                           |  - JWT HttpOnly + Lockout |
|  - HUD Terapung + Jadual Sejarah | <---------------------------------------> |  - SlowAPI + Guard CSRF   |
|  - Osiloskop %MVC EMG Langsung   |          REST API (/api/*)                |  - PostgreSQL + Alembic   |
+----------------------------------+                                           +-------------+-------------+
                                                                                             |
                                                                               API Resend    v
                                                                               +---------------------------+
                                                                               |   OTP E-mel (Tamat 10m)   |
                                                                               +---------------------------+
```

---

## 🔌 Skematik Litar & Pendawaian Perkakasan

<p align="center">
  <img src="Schematic_myomotion_2026-11-12.png" width="860" alt="Skematik Litar Perkakasan MyoMotion" />
</p>

* 📄 **Muat Turun PDF Skematik Boleh Cetak:** [`Schematic_myomotion_2026-11-12.pdf`](Schematic_myomotion_2026-11-12.pdf)
* 📄 **Panduan Terperinci Pinout & Pendawaian:** [`esp32(public)/PINOUT_AND_WIRING_MY.md`](esp32%28public%29/PINOUT_AND_WIRING_MY.md)

---

## 📌 Jadual Pinout Perkakasan

| Pin ESP32 | Komponen Disambung | Isyarat / Bas | Spesifikasi Teknikal |
| :--- | :--- | :--- | :--- |
| **GPIO 21** | BNO055 Rujukan (#1) `SDA` | I2C Bus 0 (`Wire`) | Logik 3.3V, Alamat I2C `0x29` (Segmen Proksimal) |
| **GPIO 22** | BNO055 Rujukan (#1) `SCL` | I2C Bus 0 (`Wire`) | Logik 3.3V, `OPERATION_MODE_IMUPLUS` (6-DoF) |
| **GPIO 18** | BNO055 Dinamik (#2) `SDA` | I2C Bus 1 (`TwoWire(1)`) | Logik 3.3V, Alamat I2C `0x29` (Segmen Distal) |
| **GPIO 19** | BNO055 Dinamik (#2) `SCL` | I2C Bus 1 (`TwoWire(1)`) | Logik 3.3V, `OPERATION_MODE_IMUPLUS` (6-DoF) |
| **GPIO 32** | MyoWare 2.0 `ENV` | Input Analog (`ADC1_CH4`) | Resolusi 12-bit (`0–4095`), atenuasi `ADC_11db` |
| **3V3** | BNO055 #1, #2 &amp; MyoWare `VIN` | Rel Kuasa | 3.3V DC teratur (diasingkan melalui pengasing USB ADuM) |
| **GND** | BNO055 #1, #2 &amp; MyoWare `GND` | Bumi Sepunya | Satah bumi terasing sepunya |

---

## ✨ Ciri Utama &amp; Inovasi Algoritma

* **Kinematik 6-DoF Bebas Magnetometer (`IMUPLUS`) & Pemulihan Automatik:** Mengunci kedua-dua sensor Bosch BNO055 kepada gabungan Giroskop + Akselerometer melalui dwi-bas I2C 100 kHz bertamat masa 50 ms, pengawal anti-`NaN`/kuaternion-sifar, serta pemulihan `IMUPLUS` automatik jika berlaku *brownout*.
* **Saluran Dwi-Senaman Nyahganding Pulas (*Twist-Decoupled*):**
  * **Penyingkiran Ofset Bingkai Distal:** Mengira $q_{\text{joint}} = q_{\text{offset}}^* \otimes q_{\text{rel}}$ bagi menghapuskan kebocoran sudut gulung (*roll crosstalk*) pemasangan antara dua sensor untuk kedua-dua senaman.
  * **Elbow Curl (Biceps):** Sudut hayunan paksi tulang tulen $\theta = \text{atan2}\!\left(\sqrt{v_y^2 + v_z^2},\; v_x\right)$ sepanjang paksi membujur $[1, 0, 0]^T$ — kebal sepenuhnya terhadap pulasan lengan kiri-kanan ($\pm 180^\circ$ pronasi/supinasi kekal $0.0^\circ$) dan sudut pemasangan tali sensor, dengan had ROM Lurus (`Min`) dan Fleksi Maksimum (`Max`).
  * **Wrist Curl (Forearm):** Unjuran pic sagital 1-DoF bertanda $\phi = \text{atan2}(-v_z, v_x)$ yang hanya mengukur lenturan naik-turun sambil mengabaikan pulasan pergelangan tangan serta sisihan kiri-kanan, dengan had ROM Bawah (`Bottom`) dan Atas (`Top`).
* **Bioumpan Balik MyoWare 2.0 12-Bit:** Penapis purata 8-sampel dengan penormalan dua titik **Relax Baseline (0%)** dan **Max Grip Peak 3-Saat (100%)**.
* **Mesin Keadaan Ulangan Hibrid (Disahkan EMG):** Mengira ulangan sah hanya apabila sendi merentasi julat ROM terkalibrasi (`<=25%` ke `>=75%`) *serta* pengaktifan otot melebihi `>= 20% MVC`, mengelakkan ayunan tangan pasif daripada dikira sebagai ulangan.
* **UI Studio Klinikal 3D Satu-Halaman:** Pentas skrin penuh **Three.js WebGL lengan & pergelangan tangan anatomi 3D** (dengan sandaran Kanvas 2D), kontraksi otot & cahaya sEMG dinamik, gelembung HUD terapung, helaian Sejarah Sesi + eksport CSV apabila tatal ke bawah, modal Tetapan terapung, pop-up pengesahan tersuai, tema Cerah Warm Stone / Gelap Espresso Titanium, serta skrin log masuk sinema 3D.
* **Pengaktifan Automatik & Diagnostik Langsung:** Papan pemuka memilih peranti berdaftar secara automatik dan menghantar arahan `mode:elbow`/`mode:wrist` dari mod `IDLE`; ESP32 memaparkan log Serial `[LIVE]` setiap 500 ms manakala `myomotion_backend` mencatat log `[MQTT DATA]` setiap 1 saat dalam Docker.
* **Keselamatan Bertaraf Perusahaan:** JWT disimpan secara eksklusif dalam kuki `HttpOnly`, `Secure`, `SameSite=Lax`, pengesahan asal CSRF, penguncian akaun 15 minit selepas 5 cubaan log masuk gagal, OTP Resend 10 minit sekali guna, pengehadan kadar `SlowAPI`, serta kontena Docker bukan-root.

---

## 📁 Struktur Repositori

```text
.
├── .gitignore
├── README.md
├── README_MY.md
├── logo.svg
├── favicon.svg
├── favicon.ico
├── Schematic_myomotion_2026-11-12.png
├── Schematic_myomotion_2026-11-12.pdf
├── esp32(public)/
│   ├── README.md
│   ├── README_MY.md
│   ├── PINOUT_AND_WIRING.md
│   ├── PINOUT_AND_WIRING_MY.md
│   ├── MQTT_SPECIFICATION.md
│   ├── MQTT_SPECIFICATION_MY.md
│   ├── FLASHING_AND_SETUP.md
│   ├── FLASHING_AND_SETUP_MY.md
│   └── MyoMotion_ESP32_Firmware/
│       └── MyoMotion_ESP32_Firmware.ino
└── MyoMotion/
    ├── .env.example
    ├── docker-compose.yml
    ├── simulate_node.py
    ├── run_simulation.sh
    ├── README.md
    ├── README_MY.md
    ├── API_DOCUMENTATION.md
    ├── API_DOCUMENTATION_MY.md
    ├── DOCKER_AND_SERVICES.md
    ├── DOCKER_AND_SERVICES_MY.md
    ├── SECURITY_AND_ARCHITECTURE.md
    ├── SECURITY_AND_ARCHITECTURE_MY.md
    ├── mosquitto/
    │   └── config/
    │       └── mosquitto.conf
    ├── backend/
    │   ├── Dockerfile
    │   ├── requirements.txt
    │   ├── alembic.ini
    │   ├── alembic/
    │   ├── main.py
    │   ├── database.py
    │   ├── schemas.py
    │   ├── auth.py
    │   ├── middleware.py
    │   ├── email_service.py
    │   ├── mqtt_manager.py
    │   ├── websocket_manager.py
    │   └── routers/
    │       ├── auth_routes.py
    │       ├── device_routes.py
    │       ├── rehab_routes.py
    │       └── telemetry_routes.py
    └── frontend/
        ├── Dockerfile
        ├── nginx.conf
        ├── index.html
        ├── rehab.html
        ├── history.html
        ├── settings.html
        ├── login.html
        ├── privacy.html
        ├── 404.html
        ├── style.css
        ├── app.js
        ├── auth.js
        ├── arm-animation.js
        ├── favicon.ico
        ├── favicon.svg
        ├── logo.svg
        ├── og-preview.png
        ├── robots.txt
        ├── sitemap.xml
        └── llms.txt
```

---

## 🚀 Panduan Mula Pantas

### 1. Lancarkan Susunan Docker
```bash
# Pastikan rangkaian Docker sepunya wujud
docker network inspect pwn20wnd-network >/dev/null 2>&1 || docker network create pwn20wnd-network

# Tetapkan pemboleh ubah persekitaran
cd MyoMotion
cp .env.example .env
# Kemas kini .env dengan kata laluan PostgreSQL, kunci rahsia JWT dan kunci API Resend anda

# Bina dan jalankan semua perkhidmatan
docker compose up -d --build
```

### 2. Muat Naik Perisian Tegar ESP32 atau Jalankan Simulator Perkakasan
* **ESP32 Fizikal:** Buka `esp32(public)/MyoMotion_ESP32_Firmware/MyoMotion_ESP32_Firmware.ino` dalam Arduino IDE, muat naik ke ESP32, sambung ke WiFi `MyoMotionAP` (portal tawan 20 saat), dan masukkan SSID WiFi serta hos/port broker MQTT anda. Panduan penuh: [`esp32(public)/FLASHING_AND_SETUP_MY.md`](esp32%28public%29/FLASHING_AND_SETUP_MY.md).
* **Simulator Perkakasan (Tanpa ESP32):**
  ```bash
  cd MyoMotion
  ./run_simulation.sh
  ```

### 3. Akses Papan Pemuka
1. Layari `http://localhost:8841/login` dan daftar akaun anda menggunakan OTP e-mel.
2. Pada papan pemuka studio satu-halaman (`/`), klik ikon gear **Settings** (`/#settings`) dan pautkan alamat MAC ESP32 anda (cth: `CC7B5C284994`).
3. Tutup modal tersebut — studio akan memilih dan mengaktifkan mod ESP32 anda secara automatik. Pilih **Elbow Curl** atau **Wrist Curl**, kalibrasi Relax/MVC serta had ROM, mulakan rakaman, dan tatal ke bawah bila-bila masa untuk melihat atau mengeksport **Sejarah Sesi** (laluan lama `/rehab`, `/history`, `/settings` diubah hala automatik ke `/`, `/#history`, dan `/#settings`).

---

## 📜 Lesen
* Dibangunkan untuk **Tujuan Pendidikan Sahaja**.
