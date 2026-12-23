# NetGov Monitor

Aplikasi pemantauan perangkat jaringan instansi (Router, Switch, Access Point, dan UPS) setiap **60 detik**, dilengkapi notifikasi Telegram otomatis dan sistem tiket gangguan (*Cause*, *Tabel Action*, serta lampiran dokumentasi).

## Aturan Pemantauan & Keamanan

- **Router**: Probe **ICMP** (4 paket, timeout 2 detik), **TCP** (port `80`/`443`), dan **SNMP** (atau profil **Internet / WAN**). Data SNMP yang dipantau hanya `sysUpTime` (`1.3.6.1.2.1.1.3.0`) setiap 60 detik (timeout 3 detik, retry 1x) dan `sysName` (`1.3.6.1.2.1.1.5.0`) secara internal untuk verifikasi identitas.
- **Switch & Access Point**: Hanya probe **ICMP** dan **TCP** port `80`/`443`.
- **UPS**: Probe **SNMP** untuk `sysName`, `sysUpTime`, tegangan, sumber daya, dan estimasi backup, ditambah **ICMP** satu kali per IP bersama. Tidak menjalankan TCP atau mengambil kapasitas baterai. Notifikasi Telegram hanya dikirim saat sumber daya berubah antara PLN dan baterai; notifikasi kembali ke PLN memuat durasi baterai.
- **Status Keterjangkauan**:
  - `Belum dicek`, `Terjangkau (terverifikasi)`, `Terjangkau (belum terverifikasi)`, `Terjangkau, ping diblokir`, `Lambat` (latensi di atas ambang default 100 ms atau ada *packet loss*), `Tidak terjangkau` (semua probe gagal **3 siklus berturut-turut**), dan `Lokasi terputus` (>= 2 atau seluruh perangkat di lokasi yang sama gagal bersamaan).
  - **Monitor terputus**: Jika 1–2 IP referensi gagal dijangkau bersamaan, perubahan status dan notifikasi Telegram ditahan agar tidak terjadi *false alert*.
- **Keamanan**: Wajib login dan validasi IPv4 ketat tanpa eksekusi shell dari input pengguna. Community SNMP dan Chat ID Telegram tersimpan terenkripsi di database, token bot berada di `.env`, dan nilai rahasia tidak dikembalikan ke frontend atau log.

---

## Struktur Proyek

```text
├── server.ts               # Server API Express, autentikasi, migrasi startup, & Vite (port 3000)
├── src/
│   ├── App.tsx             # Shell utama aplikasi & navigasi sidebar (termasuk sub-menu Traffic Router & UPS)
│   ├── components/         # Dashboard, Laporan Up/Down, Traffic Router, Telemetri UPS, Perangkat, Tiket, Pengaturan
│   ├── db/                 # Skema Drizzle PostgreSQL, drizzle.config.ts, & fallback in-memory database
│   ├── lib/                # Helper enkripsi AES-256-GCM, fetch API, & sesi login
│   ├── middleware/         # Middleware autentikasi sesi & kontrol peran (Admin / Teknisi)
│   ├── services/           # Engine probe ICMP/TCP/SNMP, kolektor traffic router & voltase UPS per 60 detik
│   └── types/              # Tipe TypeScript, label status, & formatter durasi/traffic/voltase
└── .env.example            # Template variabel lingkungan
```

---

## Cara Mengisi `.env`

Salin `.env.example` menjadi `.env`:

```bash
cp .env.example .env
```

Isi variabel berikut sesuai lingkungan server Anda:

```env
# Wajib untuk produksi: gunakan string acak minimal 32 karakter
SESSION_SECRET=ganti_dengan_secret_acak_minimal_32_karakter
ENCRYPTION_KEY=ganti_dengan_kunci_enkripsi_minimal_32_karakter

# Notifikasi Telegram (dari @BotFather dan ID grup/chat tujuan)
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=

# 1-2 IP referensi untuk mendeteksi "Monitor terputus" (pisahkan koma)
MONITOR_REF_IPS=192.168.1.1,1.1.1.1

# Isi 1 jika server berada di belakang satu reverse proxy (Nginx/Caddy).
# Kosongkan jika diakses langsung agar rate-limit login tidak bisa dipalsukan.
TRUST_PROXY=

# Database PostgreSQL (opsional: jika kosong, sistem otomatis memakai memori lokal)
SQL_HOST=localhost
SQL_USER=netgov
SQL_PASSWORD=password_kuat
SQL_DB_NAME=netgov_monitor
```

> Catatan: `TELEGRAM_CHAT_ID` dan `MONITOR_REF_IPS` juga dapat diatur oleh Admin melalui menu **Pengaturan → Telegram** di UI (tersimpan terenkripsi di database). Nilai `TELEGRAM_CHAT_ID` di `.env` diprioritaskan jika diisi.

---

## Cara Menjalankan (Mode Pengembangan)

**Prasyarat:** Node.js 20+

1. Instal dependensi:
   ```bash
   npm install
   ```
2. Jika menggunakan PostgreSQL, siapkan database lalu dorong skema:
   ```bash
   npm run db:push
   ```
3. Jalankan server pengembangan di port `3000`:
   ```bash
   npm run dev
   ```
4. Buka browser ke `http://localhost:3000`, lalu buat akun **Admin** pertama pada halaman aktivasi awal.

---

## Cara Memasang di Server LAN Kantor (Produksi)

Untuk memantau IP internal secara langsung, jalankan aplikasi di server Linux yang terhubung ke jaringan LAN/VPN kantor. Router, Switch, dan Access Point menggunakan ICMP/TCP; UPS menggunakan ICMP/SNMP (UDP 161):

1. **Instalasi & Build**:
   ```bash
   npm ci
   npm run build
   ```
2. **Pastikan Utilitas `ping` Tersedia**:
   Aplikasi menjalankan `/bin/ping` atau `ping` tanpa shell (`execFile`) dengan 4 paket. Di sebagian container Linux minimal, pastikan `iputils-ping` terpasang.
3. **Jalankan Server Produksi** (port `3000`):
   ```bash
   npm start
   ```
4. **Opsional — Jalankan Permanen dengan PM2 atau systemd**:
   ```bash
   npm install -g pm2
   pm2 start npm --name "netgov-monitor" -- start
   pm2 save
   ```
   Atau gunakan reverse proxy (Nginx/Caddy) dengan HTTPS mengarah ke `http://127.0.0.1:3000`.
