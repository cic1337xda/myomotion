# Kawalan Keselamatan &amp; Seni Bina Biomekanik

> Perincian pertahanan keselamatan web/API, aliran pengesahan, serta algoritma ulangan hibrid ROM + sEMG.

## 📑 Language Options / Pilihan Bahasa
* 🇬🇧 **[English](SECURITY_AND_ARCHITECTURE.md)**
* 🇲🇾 **[Bahasa Melayu (Semasa)](SECURITY_AND_ARCHITECTURE_MY.md)**

---

## 🛡️ 1. Seni Bina Keselamatan Web &amp; API

1. **Kuki Sesi Kalis-XSS:** Token JWT hanya dikeluarkan di dalam kuki `HttpOnly`, `Secure`, `SameSite=Lax` (`access_token`)—tidak pernah disimpan dalam `localStorage` atau `sessionStorage`.
2. **Pengesahan Asal CSRF:** `SecurityAndTracingMiddleware` menyemak pengepala `Origin` dan `Referer` bagi semua permintaan `POST`, `PUT`, `DELETE`, dan `PATCH` untuk menyekat mutasi rentas-tapak (`403 Forbidden`).
3. **Pengepala Keselamatan HTTP &amp; Penjejakan Permintaan:** Setiap respons menyuntik `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, serta UUID unik `X-Request-ID`.
4. **Perlindungan Daya Kasar (Had Kadar + Sekatan Akaun):**
   * `SlowAPI` mengehadkan `5/minit` pada `/login` dan `3/minit` pada `/send-otp`, `/register`, `/forgot-password`, serta `/reset-password`.
   * Akaun dikunci automatik selama **15 minit** (`423 Locked`) selepas **5 cubaan log masuk gagal berturut-turut**.
5. **Pengesahan OTP Kriptografi:** Kod 6-digit sekali guna tamat tempoh dalam **10 minit** dan terbatal secara automatik selepas **5 cubaan salah**.
6. **Kekuatan Kata Laluan &amp; Pencincangan:** Mewajibkan $\ge 8$ aksara (maks 70 bait), huruf besar, huruf kecil, nombor, dan simbol khas sebelum dicincang dengan Bcrypt (`passlib`).
7. **Penguatkuasaan Pemilikan Ketat (Pencegahan BOLA/IDOR):** Setiap pertanyaan peranti dan sesi rehabilitasi ditapis dengan `user_id == current_user.id`. Semakan admin hanya berlaku di pelayan (`get_current_admin`).
8. **Kekebalan Suntikan SQL &amp; Kontena Bukan-Root:** 100% pertanyaan berparameter melalui SQLAlchemy ORM; kontena FastAPI dijalankan sebagai pengguna terhad `appuser`.

---

## 🧠 2. Kinematik Biomekanik &amp; Algoritma Kiraan Ulangan

### A. Elbow Curl (Biceps — Sudut Hayunan Paksi Tulang Nyahganding Pulas)
* Orientasi relatif: $q_{\text{rel}} = q_{\text{prox}}^* \otimes q_{\text{dist}}$, disifarkan dalam bingkai tempatan distal melalui $q_{\text{joint}} = q_{\text{offset}}^* \otimes q_{\text{rel}}$ (menghapuskan kebocoran sudut gulung pemasangan antara tali sensor proksimal dan distal).
* Memutarkan paksi membujur tulang $\mathbf{v} = [1, 0, 0]^T$ melalui $\mathbf{v}' = q_{\text{joint}} \otimes \mathbf{v} \otimes q_{\text{joint}}^*$ dan mengira sudut hayunan tulen:
  $$\theta = \text{atan2}\!\left(\sqrt{v_y^2 + v_z^2},\; v_x\right)$$
  yang dilicinkan dengan penapis EMA ($\alpha = 0.20$). Kebal sepenuhnya terhadap pulasan lengan kiri-kanan ($\pm 180^\circ$ kekal $0.0^\circ$) serta sudut peletakan tali di sekeliling forearm.
* Penormalan ROM terkalibrasi antara **Lurus (`elbow_min`)** dan **Fleksi Maksimum (`elbow_max`)**:
  $$\text{progress} = \frac{\theta - \theta_{\min}}{\theta_{\max} - \theta_{\min}}$$

### B. Wrist Curl (Forearm — Pic Sagital 1-DoF Bertanda)
* Menggunakan penyingkiran ofset bingkai distal yang sama $q_{\text{joint}} = q_{\text{offset}}^* \otimes q_{\text{rel}}$ dan mengunjurkan paksi membujur $[1, 0, 0]^T$ untuk mendapatkan pic sagital bertanda $\phi = \text{atan2}(-v_z, v_x)$ tanpa kekunci gimbal — mengasingkan lenturan naik-turun sambil menolak pulasan pergelangan tangan serta sisihan kiri-kanan.
* Penormalan ROM terkalibrasi antara **Bawah (`bottom`)** dan **Atas (`top`)**:
  $$\text{progress} = \frac{\phi - \phi_{\text{bottom}}}{\phi_{\text{top}} - \phi_{\text{bottom}}}$$

### C. Mesin Keadaan Ulangan Hibrid Disahkan EMG
Bagi memastikan ayunan tangan pasif tanpa pengaktifan otot tidak dikira sebagai ulangan terapi:
1. Pengguna bermula di zon rehat (`progress <= 0.25`).
2. Semasa pergerakan naik ke atas, `peakEmgInRep` merakam puncak `%MVC` MyoWare 2.0.
3. Apabila `progress >= 0.75` **DAN** `peakEmgInRep >= 20% MVC`, **+1 ulangan sah** direkodkan dan dikunci sehingga anggota kembali ke `<= 0.25`.
