# NetGov Monitor

Aplikasi pemantauan perangkat jaringan (Router, Switch, Access Point, dan Baterai UPS) berbasis **Ping & SNMP** secara otomatis setiap 60 detik, lengkap dengan notifikasi Telegram dan sistem tiket gangguan (*Cause*, *Tabel Action*, serta lampiran foto dokumentasi).

## Fitur Utama

- **Monitoring Otomatis 60 Detik**: Memindai status Online/Offline, latensi respons (ms), serta pembacaan SNMP (MIB-2 & telemetri baterai UPS).
- **Kategori Perangkat Terstruktur**: Router, Switch (*Switch Akses*, *Switch Distribusi*, *Core Switch*), Access Point, dan Baterai UPS, termasuk impor massal hingga 500 IP.
- **Inspeksi OID SNMP**: Pengujian IP langsung, pemindaian OID perangkat, serta riwayat perubahan status.
- **Sistem Tiketing & Tabel Action**: Pencatatan nomor tiket otomatis (`TKT-YYYY-XXXX`), *Cause* (akar penyebab), riwayat tindakan teknisi, dan unggah foto/PDF dokumentasi.
- **Notifikasi Telegram & Multi-Peran**: Pengiriman peringatan saat perangkat offline/pulih atau baterai UPS rendah, dengan manajemen akun **Admin** dan **User (Teknisi)**.

## Struktur Proyek

```text
├── index.html              # Entry HTML & Google Fonts
├── server.ts               # Express API server, auth, & Vite dev middleware (port 3000)
├── src/
│   ├── App.tsx             # Shell utama aplikasi & navigasi sidebar
│   ├── index.css           # Konfigurasi Tailwind CSS & token tipografi
│   ├── main.tsx            # Entry point React
│   ├── components/         # Komponen UI (Dashboard, Devices, Modals, Tickets, Settings, Login)
│   ├── db/                 # Skema Drizzle PostgreSQL & fallback in-memory database
│   ├── lib/                # Helper fetch API & sesi autentikasi
│   ├── middleware/         # Middleware autentikasi JWT/session & kontrol peran
│   ├── services/           # Engine pemindaian IP, SNMP, NUT UPS, & scheduler 60 detik
│   └── types/              # Definisi tipe TypeScript & formatter domain
└── .env.example            # Contoh variabel lingkungan server
```

## Menjalankan Secara Lokal

**Prasyarat:** Node.js 20+

1. Instal dependensi:
   ```bash
   npm install
   ```

2. *(Opsional)* Salin `.env.example` menjadi `.env` jika ingin menghubungkan PostgreSQL dan Bot Telegram. Jika tidak diatur, aplikasi otomatis berjalan menggunakan penyimpanan sementara di memori:
   ```env
   TELEGRAM_BOT_TOKEN=
   SESSION_SECRET=
   SQL_HOST=
   SQL_USER=
   SQL_PASSWORD=
   SQL_DB_NAME=
   ```

3. Jalankan mode pengembangan (port `3000`):
   ```bash
   npm run dev
   ```

4. Untuk build produksi:
   ```bash
   npm run build
   npm start
   ```
