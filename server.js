require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = 3000;
const AVG_MIN = 10; // hasta başına ortalama muayene süresi (dk)

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GROQ_KEY = process.env.GROQ_API_KEY;
const list = (v, def) => (v || def).split(',').map(s => s.trim()).filter(Boolean);
const GEMINI_MODELS = list(process.env.GEMINI_MODELS, 'gemini-3.5-flash-lite,gemini-3.8-flash');
const GROQ_MODELS = list(process.env.GROQ_MODELS, 'llama-3.3-70b-versatile,llama-3.1-8b-instant');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- KLİNİKLER ---------------- */
const CLINICS = [
  'Dahiliye', 'Kardiyoloji', 'Nöroloji', 'Ortopedi ve Travmatoloji', 'Genel Cerrahi',
  'Göğüs Hastalıkları', 'Kulak Burun Boğaz', 'Göz Hastalıkları', 'Cildiye (Dermatoloji)',
  'Üroloji', 'Kadın Hastalıkları ve Doğum', 'Çocuk Sağlığı ve Hastalıkları',
  'Psikiyatri', 'Gastroenteroloji', 'Acil Servis'
];

/* ---------------- İLÇE -> BAYRAKLI TAHMİNİ SÜRELER (dk) ----------------
   BURAYI KENDİN DÜZENLE. Değerler yaklaşık tahmindir (trafiksiz, araçla). */
const TRAVEL = {
  'Aliağa': 55, 'Balçova': 25, 'Bayındır': 65, 'Bayraklı': 5, 'Bergama': 85,
  'Beydağ': 90, 'Bornova': 20, 'Buca': 25, 'Çeşme': 70, 'Çiğli': 20,
  'Dikili': 80, 'Foça': 55, 'Gaziemir': 35, 'Güzelbahçe': 40, 'Karabağlar': 25,
  'Karaburun': 90, 'Karşıyaka': 15, 'Kemalpaşa': 40, 'Kınık': 100, 'Kiraz': 95,
  'Konak': 15, 'Menderes': 45, 'Menemen': 35, 'Narlıdere': 30, 'Ödemiş': 80,
  'Seferihisar': 55, 'Selçuk': 70, 'Tire': 70, 'Torbalı': 50, 'Urla': 50
};

const pad = n => String(n).padStart(2, '0');

function travelInfo(district, time) {
  const base = TRAVEL[district];
  if (base == null) return null;
  let factor = 1;
  let leaveBy = null;
  if (time && /^\d{2}:\d{2}$/.test(time)) {
    const [h, m] = time.split(':').map(Number);
    // yoğun saat çarpanı: 07-09 ve 17-19 arası %30 daha uzun
    if ((h >= 7 && h < 9) || (h >= 17 && h < 19)) factor = 1.3;
    const minutes = Math.round(base * factor);
    let tot = h * 60 + m - minutes;
    if (tot < 0) tot += 1440;
    leaveBy = `${pad(Math.floor(tot / 60))}:${pad(tot % 60)}`;
    return { district, minutes, leaveBy, rush: factor > 1 };
  }
  return { district, minutes: base, leaveBy: null, rush: false };
}

/* ---------------- KULLANICILAR (demo) ---------------- */
const users = [
  { username: 'hasta1', password: '1234', role: 'patient', name: 'Ayşe Yılmaz' },
  { username: 'hasta2', password: '1234', role: 'patient', name: 'Mehmet Demir' },
  { username: 'hasta3', password: '1234', role: 'patient', name: 'Zeynep Kaya' },
  { username: 'doktor1', password: '1234', role: 'doctor', name: 'Dr. Ali Şahin', clinic: 'Dahiliye' },
  { username: 'doktor2', password: '1234', role: 'doctor', name: 'Dr. Elif Arslan', clinic: 'Kardiyoloji' },
  { username: 'doktor3', password: '1234', role: 'doctor', name: 'Dr. Can Öztürk', clinic: 'Nöroloji' }
];

const sessions = new Map(); // token -> user

function auth(role) {
  return (req, res, next) => {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const user = sessions.get(token);
    if (!user) return res.status(401).json({ error: 'Giriş gerekli' });
    if (role && user.role !== role) return res.status(403).json({ error: 'Yetkisiz' });
    req.user = user;
    next();
  };
}

/* ---------------- SIRA VERİSİ ---------------- */
let tickets = [];
let ticketId = 1;
const counters = {}; // klinik -> son numara

function ahead(t) {
  if (t.status !== 'waiting') return 0;
  return tickets.filter(x => x.clinic === t.clinic && x.status === 'waiting' && x.number < t.number).length;
}

function view(t) {
  const a = ahead(t);
  return {
    id: t.id, number: t.number, clinic: t.clinic, status: t.status,
    ahead: a, waitMin: a * AVG_MIN,
    district: t.district, appointmentTime: t.appointmentTime,
    travel: t.district ? travelInfo(t.district, t.appointmentTime) : null
  };
}

/* ---------------- ROUTES ---------------- */
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const u = users.find(x => x.username === username && x.password === password);
  if (!u) return res.status(401).json({ error: 'Kullanıcı adı veya şifre hatalı' });
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, u);
  res.json({ token, user: { username: u.username, name: u.name, role: u.role, clinic: u.clinic } });
});

app.get('/api/meta', auth(), (req, res) => {
  res.json({ clinics: CLINICS, districts: Object.keys(TRAVEL).sort((a, b) => a.localeCompare(b, 'tr')) });
});

app.get('/api/travel', auth(), (req, res) => {
  const info = travelInfo(req.query.district, req.query.time);
  if (!info) return res.status(400).json({ error: 'İlçe bulunamadı' });
  res.json(info);
});

/* ================= AI TRİYAJ =================
   Sıra: 1) Gemini  2) Groq (yedek)  3) Kural tabanlı (son çare) */
const TRIAGE_PROMPT = `Sen İzmir Bayraklı Şehir Hastanesi için çalışan bir triyaj yönlendirme asistanısın.
Hastanın şikayetlerine göre aşağıdaki listeden SADECE BİR poliklinik seç:
${CLINICS.join(', ')}

Kurallar:
- Teşhis koyma, ilaç önerme. Sadece doğru branşa yönlendir.
- Göğüs ağrısı + nefes darlığı, bilinç kaybı, felç belirtileri, şiddetli kanama, ciddi travma gibi yaşamı tehdit eden durumlarda clinic="Acil Servis" ve urgency="acil" ver.
- Emin değilsen "Dahiliye" seç (çocuk hasta ise "Çocuk Sağlığı ve Hastalıkları").
- Yalnızca şu JSON formatında, Türkçe cevap ver:
{"clinic":"...","urgency":"düşük|orta|yüksek|acil","reason":"1-2 cümle gerekçe","advice":"kısa not"}`;

// Ortak istek fonksiyonu: 429/500/503 ve zaman aşımında tekrar dener
async function postWithRetry(label, url, headers, body) {
  let lastErr = label + ': bilinmeyen hata';
  for (let attempt = 0; attempt < 1; attempt++) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000)
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok) return data;
      lastErr = `${label} (${r.status}): ${data.error?.message || 'hata'}`;
      console.warn(lastErr);
      if (![429, 500, 503].includes(r.status)) break; // kalıcı hata, tekrar deneme
    } catch (e) {
      lastErr = `${label}: ${e.message}`;
    }
    await sleep(200); // 1sn, 2sn, 4sn
  }
  throw new Error(lastErr);
}

async function callGemini(symptoms) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY yok');
  let lastErr;
  for (const model of GEMINI_MODELS) {
    // Önce "düşünmeyi kıs" ayarıyla dene (hızlı). Model bu ayarı kabul etmezse (400) ayarsız dene.
    for (const fast of [true, false]) {
      try {
        const generationConfig = {
          responseMimeType: 'application/json',
          temperature: 0.2,
          maxOutputTokens: 800
        };
        if (fast) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
        const data = await postWithRetry(
          'Gemini ' + model,
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          { 'x-goog-api-key': GEMINI_KEY },
          {
            systemInstruction: { parts: [{ text: TRIAGE_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: symptoms }] }],
            generationConfig
          }
        );
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) { console.log('AI: Gemini', model, fast ? '(hızlı mod)' : ''); return text; }
        lastErr = new Error('Gemini boş cevap verdi');
        break;
      } catch (e) {
        lastErr = e;
        if (!/\(400\)/.test(e.message)) break; // 400 değilse ayarsız denemenin anlamı yok
      }
    }
  }
  throw lastErr;
}

async function callGroq(symptoms) {
  if (!GROQ_KEY) throw new Error('GROQ_API_KEY yok');
  let lastErr;
  for (const model of GROQ_MODELS) {
    try {
      const data = await postWithRetry(
        'Groq ' + model,
        'https://api.groq.com/openai/v1/chat/completions',
        { Authorization: 'Bearer ' + GROQ_KEY },
        {
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: TRIAGE_PROMPT },
            { role: 'user', content: symptoms }
          ]
        }
      );
      const text = data.choices?.[0]?.message?.content;
      if (text) { console.log('AI: Groq', model); return text; }
      lastErr = new Error('Groq boş cevap verdi');
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// Son çare: internet/AI olmasa da sunum bozulmasın diye basit anahtar kelime eşleştirme
const RULES = [
  { clinic: 'Acil Servis', urgency: 'acil', words: ['bilinç kaybı', 'bayıl', 'felç', 'şiddetli kanama', 'göğüs ağrısı ve nefes', 'zehirlen', 'kaza'] },
  { clinic: 'Kardiyoloji', urgency: 'yüksek', words: ['göğüs ağrı', 'çarpıntı', 'tansiyon', 'kalp'] },
  { clinic: 'Nöroloji', urgency: 'orta', words: ['baş ağrı', 'başım ağr', 'baş dönme', 'uyuşma', 'migren', 'nöbet'] },
  { clinic: 'Ortopedi ve Travmatoloji', urgency: 'orta', words: ['kırık', 'bel ağrı', 'diz', 'omuz', 'eklem', 'burkul', 'kemik'] },
  { clinic: 'Gastroenteroloji', urgency: 'orta', words: ['karın ağrı', 'mide', 'bulantı', 'ishal', 'kusma', 'reflü'] },
  { clinic: 'Göğüs Hastalıkları', urgency: 'orta', words: ['öksürük', 'nefes darl', 'astım', 'balgam'] },
  { clinic: 'Kulak Burun Boğaz', urgency: 'düşük', words: ['kulak', 'boğaz', 'burun', 'sinüs', 'bademcik', 'ses kısıl'] },
  { clinic: 'Göz Hastalıkları', urgency: 'düşük', words: ['göz', 'görme', 'bulanık'] },
  { clinic: 'Cildiye (Dermatoloji)', urgency: 'düşük', words: ['kaşıntı', 'döküntü', 'sivilce', 'egzama', 'cilt'] },
  { clinic: 'Üroloji', urgency: 'orta', words: ['idrar', 'böbrek', 'taş düş'] },
  { clinic: 'Psikiyatri', urgency: 'orta', words: ['kaygı', 'depresyon', 'panik', 'uyuyamıyorum', 'stres'] },
  { clinic: 'Kadın Hastalıkları ve Doğum', urgency: 'orta', words: ['hamile', 'adet', 'gebelik', 'doğum'] }
];
function ruleTriage(symptoms) {
  const s = symptoms.toLocaleLowerCase('tr');
  const hit = RULES.find(r => r.words.some(w => s.includes(w)));
  return {
    clinic: hit ? hit.clinic : 'Dahiliye',
    urgency: hit ? hit.urgency : 'düşük',
    reason: hit ? 'Yazdığınız şikayetler bu bölümle ilişkili görünüyor.' : 'Şikayetiniz net bir bölüme eşleşmedi, genel değerlendirme için Dahiliye uygundur.',
    advice: 'AI servisine ulaşılamadığı için basit kurallarla önerildi. Emin değilseniz danışmaya sorun.'
  };
}

app.post('/api/triage', auth('patient'), async (req, res) => {
  const symptoms = String(req.body.symptoms || '').trim();
  if (symptoms.length < 3) return res.status(400).json({ error: 'Lütfen şikayetlerinizi yazın' });

  let text = null;
  for (const fn of [callGemini, callGroq]) {
    try { text = await fn(symptoms); break; }
    catch (e) { console.error('AI hatası ->', e.message); }
  }

  try {
    if (!text) throw new Error('Hiçbir AI servisi yanıt vermedi');
    const out = JSON.parse(text.replace(/```json|```/g, '').trim());
    if (!CLINICS.includes(out.clinic)) out.clinic = 'Dahiliye';
    return res.json(out);
  } catch (e) {
    console.error('Kural tabanlı yedeğe geçildi:', e.message);
    return res.json(ruleTriage(symptoms));
  }
});

/* ----- HASTA: SIRA ----- */
app.get('/api/ticket', auth('patient'), (req, res) => {
  const t = tickets.find(x => x.patient === req.user.username && ['waiting', 'called'].includes(x.status));
  res.json({ ticket: t ? view(t) : null });
});

app.post('/api/ticket', auth('patient'), (req, res) => {
  const { clinic, district, appointmentTime } = req.body || {};
  if (!CLINICS.includes(clinic)) return res.status(400).json({ error: 'Geçersiz klinik' });
  if (tickets.some(x => x.patient === req.user.username && ['waiting', 'called'].includes(x.status)))
    return res.status(400).json({ error: 'Zaten aktif bir sıranız var' });
  counters[clinic] = (counters[clinic] || 0) + 1;
  const t = {
    id: ticketId++, patient: req.user.username, patientName: req.user.name,
    clinic, number: counters[clinic], status: 'waiting',
    district: TRAVEL[district] != null ? district : null,
    appointmentTime: appointmentTime || null, createdAt: Date.now()
  };
  tickets.push(t);
  res.json({ ticket: view(t) });
});

app.delete('/api/ticket', auth('patient'), (req, res) => {
  const t = tickets.find(x => x.patient === req.user.username && ['waiting', 'called'].includes(x.status));
  if (t) t.status = 'cancelled';
  res.json({ ok: true });
});

/* ----- DOKTOR ----- */
app.get('/api/doctor/queue', auth('doctor'), (req, res) => {
  const clinic = req.user.clinic;
  const items = tickets.filter(x => x.clinic === clinic);
  const waiting = items.filter(x => x.status === 'waiting').sort((a, b) => a.number - b.number)
    .map(x => ({ number: x.number, name: x.patientName, district: x.district, appointmentTime: x.appointmentTime }));
  const current = items.find(x => x.status === 'called');
  res.json({
    clinic, waiting,
    current: current ? { number: current.number, name: current.patientName } : null,
    doneCount: items.filter(x => x.status === 'done').length
  });
});

app.post('/api/doctor/next', auth('doctor'), (req, res) => {
  const clinic = req.user.clinic;
  const cur = tickets.find(x => x.clinic === clinic && x.status === 'called');
  if (cur) cur.status = 'done';
  const next = tickets.filter(x => x.clinic === clinic && x.status === 'waiting')
    .sort((a, b) => a.number - b.number)[0];
  if (next) next.status = 'called';
  res.json({ ok: true });
});

app.post('/api/doctor/noshow', auth('doctor'), (req, res) => {
  const cur = tickets.find(x => x.clinic === req.user.clinic && x.status === 'called');
  if (cur) cur.status = 'noshow';
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(`Çalışıyor: http://localhost:${PORT}`));