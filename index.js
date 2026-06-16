const { 
    makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    fetchLatestBaileysVersion, 
    downloadContentFromMessage,
    generateWAMessageFromContent,
    prepareWAMessageMedia
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fetch = require('node-fetch');
const axios = require('axios');
const readline = require('readline');
const fs = require('fs');
const ffmpeg = require('fluent-ffmpeg');
const path = require('path');
const FormData = require('form-data');
const { Sticker, StickerTypes } = require('wa-sticker-formatter');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const question = (text) => new Promise((resolve) => rl.question(text, resolve));

const OWNER_NUMBER = "6283171413750"; 

global.db = {
    data: {
        users: {}
    }
};

// Sesi Game
if (!global.tebak) global.tebak = {};

function checkUserDb(senderNumber) {
    if (!global.db.data.users[senderNumber]) {
        global.db.data.users[senderNumber] = {
            exp: 1000,
            money: 5000,
            suit: 0,
            win: 0
        };
    }
}

async function downloadMedia(message, messageType) {
    const stream = await downloadContentFromMessage(message, messageType);
    let buffer = Buffer.from([]);
    for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
    }
    return buffer;
}

async function getBuffer(url, options = {}) {
    try {
        const res = await axios({
            method: "get",
            url,
            headers: { 'DNT': 1, 'Upgrade-Insecure-Requests': 1 },
            ...options,
            responseType: 'arraybuffer'
        });
        return res.data;
    } catch (e) {
        return null;
    }
}

async function getJson(url, options = {}) {
    try {
        const res = await axios({
            method: "get",
            url,
            ...options,
            responseType: 'json'
        });
        return res.data;
    } catch (e) {
        return null;
    }
}

async function uploadTelegraph(buffer, filename) {
    try {
        if (!fs.existsSync("./tmp")) fs.mkdirSync("./tmp");
        const tempPath = "./tmp/" + filename;
        fs.writeFileSync(tempPath, buffer);

        const form = new FormData();
        form.append("images", fs.createReadStream(tempPath));

        const { data } = await axios.post(
            "https://telegraph.zorner.men/upload",
            form,
            { headers: form.getHeaders() }
        );

        fs.unlinkSync(tempPath);
        return data?.links?.[0] || null;
    } catch (e) {
        console.error("Upload Telegraph Gagal:", e);
        return null;
    }
}

function convertToSticker(buffer, isVideo = false) {
    return new Promise((resolve, reject) => {
        const inputPath = path.join(__dirname, `temp_input_${Date.now()}`);
        const outputPath = path.join(__dirname, `temp_output_${Date.now()}.webp`);
        
        fs.writeFileSync(inputPath, buffer);
        
        let ff = ffmpeg(inputPath);
        if (isVideo) {
            ff.outputOptions([
                '-vcodec', 'libwebp',
                '-vf', "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease,fps=15,pad=512:512:(512-iw)/2:(512-ih)/2:color=white@0,split[a][b];[a]palettegen=reserve_transparent=on:transparency_color=ffffff[p];[b][p]paletteuse",
                '-loop', '0',
                '-ss', '00:00:00',
                '-t', '00:00:06',
                '-preset', 'default',
                '-an',
                '-vsync', '0'
            ]);
        } else {
            ff.outputOptions([
                '-vcodec', 'libwebp',
                '-vf', "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease,pad=512:512:(512-iw)/2:(512-ih)/2:color=white@0"
            ]);
        }

        ff.toFormat('webp')
          .save(outputPath)
          .on('end', async () => {
              try {
                  const webpBuffer = fs.readFileSync(outputPath);
                  fs.unlinkSync(inputPath);
                  fs.unlinkSync(outputPath);

                  const opsiWaktu = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' };
                  const waktuSekarang = new Date().toLocaleDateString('id-ID', opsiWaktu) + ' WIB';

                  const stickerSuntik = new Sticker(webpBuffer, {
                      pack: 'Buatan nya rijall', 
                      author: waktuSekarang, 
                      type: StickerTypes.FULL,
                      categories: ['🤩', '🎉'],
                      id: 'rijal-bot-exif',
                      quality: 80
                  });

                  const hasilAkhirSticker = await stickerSuntik.toBuffer();
                  resolve(hasilAkhirSticker);
              } catch (exifErr) {
                  reject(exifErr);
              }
          })
          .on('error', (err) => {
              if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
              if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
              reject(err);
          });
    });
}

async function igdl(url) {
    let data = JSON.stringify({ url, type: 'video' });
    const res = await axios.post('https://vdraw.ai/api/v1/instagram/ins-info', data, {
        headers: { 'Content-Type': 'application/json' },
    });
    return res.data?.data;
}

async function searchTikTok(query) {
    const { data } = await axios.get('https://tikwm.com/api/feed/search', {
        params: { keywords: query, count: 1 },
        timeout: 20000
    });
    if (!data || data.code !== 0 || !data.data?.videos?.length) throw 'Hasil tidak ditemukan';
    const v = data.data.videos[0];
    return `https://www.tiktok.com/@${v.author.unique_id}/video/${v.video_id}`;
}

async function getTikTok(url) {
    const { data } = await axios.get('https://tikwm.com/api/', {
        params: { url, hd: 1 },
        timeout: 20000
    });
    if (!data || data.code !== 0) throw 'Gagal mengambil data TikTok';
    return data.data;
}

function formatNumber(num = 0) { return num.toLocaleString(); }
function pickRandom(list) { return list[Math.floor(Math.random() * list.length)]; }

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false
    });

    sock.suit = sock.suit || {};

    if (!sock.authState.creds.registered) {
        console.clear();
        console.log("\x1b[36m%s\x1b[0m", "=======================================");
        console.log("\x1b[32m%s\x1b[0m", "      BOT WA MULTI DEVICE PAIRING      ");
        console.log("\x1b[36m%s\x1b[0m", "=======================================");
        
        const phoneNumber = await question('\x1b[37m[?] Masukkan Nomor WhatsApp Bot Anda (Contoh: 628xxx): \x1b[0m');
        const pairingCode = await sock.requestPairingCode(phoneNumber.trim());
        
        console.log("\n\x1b[33m%s\x1b[0m", "---------------------------------------");
        console.log(`\x1b[32m KODE PAIRING ANDA: \x1b[47m\x1b[30m  ${pairingCode}  \x1b[0m`);
        console.log("\x1b[33m%s\x1b[0m", "---------------------------------------");
    }

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect.error instanceof Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startBot();
        } else if (connection === 'open') {
            console.clear();
            console.log("\x1b[32m%s\x1b[0m", "===============================================");
            console.log("\x1b[32m%s\x1b[0m", "  ⚡ BOT RIJAL-MULTI DEVICE BERHASIL TERHUBUNG! ⚡ ");
            console.log("\x1b[32m%s\x1b[0m", "===============================================");
        }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        const m = messages[0];
        if (!m.message) return;

        const from = m.key.remoteJid;
        const isGroup = from.endsWith('@g.us');
        const rawSender = m.key.participant || m.key.remoteJid;
        const sender = rawSender.split(':')[0].split('@')[0];
        
        const msgType = Object.keys(m.message)[0];
        const msgContent = m.message[msgType];

        checkUserDb(sender);

        let body = '';
        if (msgType === 'conversation') body = m.message.conversation;
        else if (msgType === 'extendedTextMessage') body = m.message.extendedTextMessage.text;
        else if (msgType === 'imageMessage' || msgType === 'videoMessage') body = msgContent.caption;

        // --- INTERPRETER GAME TEBAK-TEBAKAN ---
        if (body && !m.key.fromMe && global.tebak[from]) {
            let gameData = global.tebak[from];
            if (body.toLowerCase().trim() === gameData.jawaban.toLowerCase().trim()) {
                global.db.data.users[sender].money += gameData.hadiah;
                await sock.sendMessage(from, { text: `🎉 *Selamat @${sender}!* Jawaban kamu benar: *${gameData.jawaban}*\n🎁 Kamu mendapatkan *Rp ${gameData.hadiah.toLocaleString()}*`, mentions: [rawSender] }, { quoted: m });
                clearTimeout(gameData.timeout);
                delete global.tebak[from];
            }
        }

        // Handler game suit pvp
        if (body && !m.key.fromMe) {
            let room = Object.values(sock.suit).find(room => room.id && room.status && [room.p.split('@')[0], room.p2.split('@')[0]].includes(sender));
            if (room) {
                let win = ''; let tie = false;
                const pClean = room.p.split('@')[0]; const p2Clean = room.p2.split('@')[0];

                if (sender === p2Clean && /^(acc(ept)?|terima|gas|oke?|tolak|gamau|nanti|ga(k.)?bisa)/i.test(body) && isGroup && room.status === 'wait') {
                    if (/^(tolak|gamau|nanti|ga(k.)?bisa)/i.test(body)) {
                        await sock.sendMessage(from, { text: `@${p2Clean} menolak suit, suit dibatalkan` }, { quoted: m });
                        clearTimeout(room.waktu); delete sock.suit[room.id]; return;
                    }
                    room.status = 'play'; room.asal = from; clearTimeout(room.waktu);
                    await sock.sendMessage(from, { text: `Suit telah dikirimkan ke private chat\n@${pClean} dan \n@${p2Clean}\n\nSilahkan pilih di private chat!`, mentions: [room.p, room.p2] });
                    const instruksiSuit = `*[ S U I T   P V P ]*\n\n👉 *GUNTING*\n👉 *BATU*\n👉 *KERTAS*`;
                    await sock.sendMessage(room.p, { text: instruksiSuit }); await sock.sendMessage(room.p2, { text: instruksiSuit });
                }

                let jwb = sender === pClean; let jwb2 = sender === p2Clean; let reg = /^(gunting|batu|kertas)/i;
                if (jwb && reg.test(body) && !room.pilih && !isGroup) {
                    room.pilih = reg.exec(body.toLowerCase())[0]; room.text = body;
                    await sock.sendMessage(room.p, { text: `Kamu memilih *${body}*` });
                }
                if (jwb2 && reg.test(body) && !room.pilih2 && !isGroup) {
                    room.pilih2 = reg.exec(body.toLowerCase())[0]; room.text2 = body;
                    await sock.sendMessage(room.p2, { text: `Kamu memilih *${body}*` });
                }

                if (room.pilih && room.pilih2) {
                    let g = /gunting/i, b = /batu/i, k = /kertas/i;
                    let stage = room.pilih, stage2 = room.pilih2;
                    if (b.test(stage) && g.test(stage2)) win = room.p;
                    else if (b.test(stage) && k.test(stage2)) win = room.p2;
                    else if (g.test(stage) && k.test(stage2)) win = room.p;
                    else if (g.test(stage) && b.test(stage2)) win = room.p2;
                    else if (k.test(stage) && b.test(stage2)) win = room.p;
                    else if (k.test(stage) && g.test(stage2)) win = room.p2;
                    else if (stage === stage2) tie = true;

                    let hasilTeks = `*═ [ HASIL SUIT PvP ] ═*\n\n`;
                    if (tie) hasilTeks += `➔ HASIL: *SERI* 🤝\n\n`;
                    hasilTeks += `@${pClean} (${room.text}) ${tie ? '' : room.p === win ? '👉 *MENANG*' : '👉 *KALAH*'}\n`;
                    hasilTeks += `@${p2Clean} (${room.text2}) ${tie ? '' : room.p2 === win ? '👉 *MENANG*' : '👉 *KALAH*'}`;
                    await sock.sendMessage(room.asal, { text: hasilTeks, mentions: [room.p, room.p2] });
                    delete sock.suit[room.id];
                }
            }
        }

        if (!body) return;

        const prefix = /^[./!#]/gi.test(body) ? body.match(/^[./!#]/gi)[0] : '#';
        const isCmd = body.startsWith(prefix);
        const command = isCmd ? body.slice(prefix.length).trim().split(/ +/).shift().toLowerCase() : '';
        const args = body.trim().split(/ +/).slice(1);
        const text = args.join(' ');

        const isOwner = rawSender.includes(OWNER_NUMBER) || sender.includes(OWNER_NUMBER);

        let isAdmins = false;
        let isBotAdmins = false;
        let participants = [];
        if (isGroup) {
            try {
                const groupMetadata = await sock.groupMetadata(from);
                participants = groupMetadata.participants;
                const botId = sock.user.id.includes(':') ? sock.user.id.split(':')[0] + '@s.whatsapp.net' : sock.user.id;
                
                isAdmins = participants.some(p => p.id.split('@')[0] === sender && (p.admin === 'admin' || p.admin === 'superadmin'));
                isBotAdmins = participants.some(p => p.id.split('@')[0] === botId.split('@')[0] && (p.admin === 'admin' || p.admin === 'superadmin'));
            } catch (e) { }
        }

        const quoted = msgType === 'extendedTextMessage' && m.message.extendedTextMessage.contextInfo ? m.message.extendedTextMessage.contextInfo : null;
        const quotedText = quoted && quoted.quotedMessage ? (quoted.quotedMessage.conversation || quoted.quotedMessage.extendedTextMessage?.text || quoted.quotedMessage.imageMessage?.caption) : null;
        const mime = quoted && quoted.quotedMessage ? Object.keys(quoted.quotedMessage)[0] : '';

        const react = async (emoji) => {
            await sock.sendMessage(from, { react: { text: emoji, key: m.key } });
        };
        
        const replyWait = async () => {
            await sock.sendMessage(from, { text: "Sabar ya ganteng, ini lagi di proses 😆" }, { quoted: m });
        };

        if (isCmd) {
            console.log(`\x1b[35m🔥 [COMMAND]\x1b[0m User: ${sender} | Executed: ${prefix}${command}`);
        }

        const aiMakerRegex = /^(tobotak|tochibi|tofunk|tofigura|tofigurav2|tofigurav3|toghibli|tohijab|tojapanese|tojepang|tokacamata|tokamboja|tolego|toliquor|tomaid|tomirror|tomoai|tomonyet|topacar|topeci|topiramida|toputih|toreal|toroblox|toroh|totato|totua|toviking|tozombie|tounderground|tohitam)$/i;
        if (aiMakerRegex.test(command)) {
            let currentMime = m.quoted ? Object.keys(m.quoted.quotedMessage)[0] : msgType;

            if (!/imageMessage/.test(currentMime)) {
                return sock.sendMessage(from, { text: `✨ *AI IMAGE CONVERTER*\n\nReply/Kirim gambar dengan caption *${prefix + command}*` }, { quoted: m });
            }

            try {
                await replyWait();
                await react("✨");

                let targetMedia = m.quoted ? m.quoted.quotedMessage.imageMessage : m.message.imageMessage;
                let buffer = await downloadMedia(targetMedia, 'image');
                let filename = `faa_${Date.now()}.jpg`;

                let imageUrl = await uploadTelegraph(buffer, filename);
                if (!imageUrl) return sock.sendMessage(from, { text: "❌ Upload media ke server gagal!" }, { quoted: m });

                let apiUrl = `https://api-faa.my.id/faa/${command}?url=${encodeURIComponent(imageUrl)}`;
                let resBuffer = await getBuffer(apiUrl);
                if (!resBuffer) return sock.sendMessage(from, { text: "❌ Sistem API sedang error, coba lagi nanti." }, { quoted: m });

                await sock.sendMessage(from, { image: resBuffer, caption: `✨ Sukses convert ke gaya *${command}*!` }, { quoted: m });
                await react("✅");
            } catch (err) {
                console.error(err);
                await react("❌");
            }
            return;
        }

        switch (command) {
            case 'owner': {
                const ownerNumber = "6283171413750"; 
                const ownerName = "Rijall✨️"; 
                
                const vcard = 'BEGIN:VCARD\n' 
                    + 'VERSION:3.0\n' 
                    + `FN:${ownerName}\n` 
                    + `TEL;type=CELL;type=VOICE;waid=${ownerNumber}:${ownerNumber}\n` 
                    + 'END:VCARD';
                
                await sock.sendMessage(from, { 
                    contacts: { 
                        displayName: ownerName, 
                        contacts: [{ vcard }] 
                    },
                    contextInfo: {
                        externalAdReply: {
                            title: "OWNER CONTACT",
                            body: `Klik untuk chat ${ownerName}`,
                            thumbnailUrl: "https://files.catbox.moe/4mfccw.jpeg",
                            sourceUrl: "https://wa.me/" + ownerNumber,
                            mediaType: 1,
                            renderLargerThumbnail: true
                        }
                    }
                }, { quoted: m });
                break;
            }

            case 'ownermenu': {
                if (!isOwner) return sock.sendMessage(from, { text: "Perintah ini khusus Owner!" }, { quoted: m });
                
                let ownerText = `*👑 OWNER MENU - RIJAL BOT 👑*

Berikut adalah perintah khusus untuk mengelola bot:

*🛠️ SYSTEM CONTROL*
• ${prefix}addmoney @tag <jumlah> (Tambah saldo user)
• ${prefix}broadcast <teks> (Kirim pengumuman ke semua grup)

*📡 CHANNEL CONTROL*
• ${prefix}createch <nama>|<desc> (Buat channel baru)

*Hanya owner yang bisa mengakses menu ini.*`;

                await sock.sendMessage(from, { text: ownerText }, { quoted: m });
                break;
            }

            case 'broadcast': {
                if (!isOwner) return sock.sendMessage(from, { text: "Khusus Owner!" }, { quoted: m });
                if (!text) return sock.sendMessage(from, { text: "Masukkan pesan yang ingin disebarkan." }, { quoted: m });
                
                let groups = Object.keys(await sock.groupFetchAllParticipating());
                for (let id of groups) {
                    await sock.sendMessage(id, { text: `*📢 BROADCAST OWNER*\n\n${text}` });
                }
                await sock.sendMessage(from, { text: `Sukses broadcast ke ${groups.length} grup.` }, { quoted: m });
                break;
            }

            case 'menu':
            case 'help': {
                await react('👋');
                
                let menuText = `*⚡ RIJAL-MULTI DEVICE MENU ⚡*

Halo! Selamat datang di Bot Rijal-Multi Device.
Berikut adalah daftar fitur lengkap yang tersedia:

*✨ AI IMAGE CONVERTER (Reply Foto)*
• ${prefix}tobotak • ${prefix}tochibi • ${prefix}tofunk
• ${prefix}tofigura • ${prefix}tofigurav2 • ${prefix}tofigurav3
• ${prefix}toghibli • ${prefix}tohijab • ${prefix}tojapanese
• ${prefix}tojepang • ${prefix}tokacamata • ${prefix}tokamboja
• ${prefix}tolego • ${prefix}toliquor • ${prefix}tomaid
• ${prefix}tomirror • ${prefix}tomoai • ${prefix}tomonyet
• ${prefix}topacar • ${prefix}topeci • ${prefix}topiramida
• ${prefix}toputih • ${prefix}toreal • ${prefix}toroblox
• ${prefix}toroh • ${prefix}totato • ${prefix}totua
• ${prefix}toviking • ${prefix}tozombie • ${prefix}tohitam
• ${prefix}tounderground

*🎨 STICKER MENU*
• ${prefix}s (Reply media)
• ${prefix}brat <teks>
• ${prefix}brathd <teks>
• ${prefix}smeme <atas|bawah>

*📡 SALURAN MENU*
• ${prefix}cekidch <link>
• ${prefix}createch <nama>|<deskripsi>

*📥 DOWNLOADER MENU*
• ${prefix}ig <link>
• ${prefix}tt <link>

*👥 GROUP MENU*
• ${prefix}hidetag <teks>
• ${prefix}promote @tag
• ${prefix}demote @tag
• ${prefix}kick @tag

*🎮 GAME MENU*
• ${prefix}suitpvp @tag → Game suit pvp jepang
• ${prefix}slot <angka> → Taruhan judi mesin slot
• ${prefix}aduayam <angka> → Taruhan sabung ayam jago
• ${prefix}roulette <angka> <warna> → Taruhan casino roulette
• ${prefix}tebakgambar → Kuis menebak arti gambar
• ${prefix}asahotak → Teka-teki melatih otak

*ℹ️ OWNER INFO*
• ${prefix}owner → Hubungi pengembang bot
• ${prefix}ownermenu → Pengaturan khusus owner

*Tekan kartu di bawah untuk info lebih lanjut.*`;

                await sock.sendMessage(from, { 
                    text: menuText, 
                    contextInfo: {
                        externalAdReply: {
                            title: "JOIN CHANNEL OFFICIAL",
                            body: "Update fitur & info terbaru Rijal Bot",
                            thumbnailUrl: "https://files.catbox.moe/4mfccw.jpeg",
                            sourceUrl: "https://whatsapp.com/channel/0029VbCrkgg7DAX1vTdGcg0i",
                            mediaType: 1,
                            renderLargerThumbnail: true
                        }
                    }
                }, { quoted: m });
                
                break;
            }

            case 'aduayam': {
                let user = global.db.data.users[sender];
                if (args.length < 1 || isNaN(args[0]) || args[0] <= 0) return sock.sendMessage(from, { text: `Format: *${prefix}${command} [jumlah taruhan]*` }, { quoted: m });
                let bet = parseInt(args[0]);
                if (user.money < bet) return sock.sendMessage(from, { text: 'Uang kamu tidak cukup untuk taruhan sabung ayam!' }, { quoted: m });
                
                await replyWait();
                user.money -= bet;
                
                let win = Math.random() >= 0.5;
                if (win) {
                    let untung = bet * 2;
                    user.money += untung;
                    await sock.sendMessage(from, { text: `🐓 *SABUNG AYAM*\n\nAyam jago kamu bertarung dengan beringas dan *MENANG*! 🎉\n💰 Kamu mendapatkan kembali uangmu dan keuntungan: *Rp ${untung.toLocaleString()}*\nSaldo saat ini: Rp ${user.money.toLocaleString()}` }, { quoted: m });
                } else {
                    await sock.sendMessage(from, { text: `🐓 *SABUNG AYAM*\n\nAyam jago kamu babak belur dihajar lawan dan *KALAH*! 🥶\n💸 Kamu kehilangan taruhan senilai: *Rp ${bet.toLocaleString()}*\nSaldo saat ini: Rp ${user.money.toLocaleString()}` }, { quoted: m });
                }
                break;
            }

            case 'roulette': {
                let user = global.db.data.users[sender];
                if (args.length < 2) return sock.sendMessage(from, { text: `Format: *${prefix}${command} [jumlah] [warna]*\nPilihan warna: *red*, *black*, *green*` }, { quoted: m });
                let bet = parseInt(args[0]);
                let warnaPilihan = args[1].toLowerCase();
                
                if (isNaN(bet) || bet <= 0) return sock.sendMessage(from, { text: 'Jumlah taruhan harus berupa angka valid!' }, { quoted: m });
                if (!['red', 'black', 'green'].includes(warnaPilihan)) return sock.sendMessage(from, { text: 'Pilihan warna salah! Gunakan: red / black / green' }, { quoted: m });
                if (user.money < bet) return sock.sendMessage(from, { text: 'Uang kamu kurang untuk bermain roulette!' }, { quoted: m });
                
                await replyWait();
                user.money -= bet;
                
                let colors = ['red', 'black', 'green'];
                let weights = [0.45, 0.45, 0.1]; 
                let rolledColor = '';
                let rand = Math.random();
                
                if (rand < weights[0]) rolledColor = 'red';
                else if (rand < weights[0] + weights[1]) rolledColor = 'black';
                else rolledColor = 'green';
                
                if (warnaPilihan === rolledColor) {
                    let multiplier = rolledColor === 'green' ? 10 : 2;
                    let totalWin = bet * multiplier;
                    user.money += totalWin;
                    await sock.sendMessage(from, { text: `🎰 *CASINO ROULETTE*\n\nRoda berputar dan berhenti di warna: *${rolledColor.toUpperCase()}*\n\n🥳 *KAMU MENANG!* Anda mendapatkan *Rp ${totalWin.toLocaleString()}*\nSaldo Anda: Rp ${user.money.toLocaleString()}` }, { quoted: m });
                } else {
                    await sock.sendMessage(from, { text: `🎰 *CASINO ROULETTE*\n\nRoda berputar dan berhenti di warna: *${rolledColor.toUpperCase()}*\n\n🥶 *KAMU KALAH!* Kehilangan *Rp ${bet.toLocaleString()}*\nSaldo Anda: Rp ${user.money.toLocaleString()}` }, { quoted: m });
                }
                break;
            }

            case 'tebakgambar': {
                if (global.tebak[from]) return sock.sendMessage(from, { text: 'Masih ada kuis yang belum terjawab di grup ini!' }, { quoted: m });
                try {
                    await replyWait();
                    let res = await getJson('https://api-faa.my.id/faa/tebakgambar');
                    if (!res || !res.image) return sock.sendMessage(from, { text: 'Gagal mengambil data kuis. Coba lagi nanti.' }, { quoted: m });
                    
                    let imageBuffer = await getBuffer(res.image);
                    global.tebak[from] = {
                        jawaban: res.jawaban,
                        hadiah: 2000,
                        timeout: setTimeout(() => {
                            if (global.tebak[from]) {
                                sock.sendMessage(from, { text: `⏰ *WAKTU HABIS!*\nJawaban yang benar adalah: *${global.tebak[from].jawaban}*` });
                                delete global.tebak[from];
                            }
                        }, 60000)
                    };
                    
                    await sock.sendMessage(from, { image: imageBuffer, caption: `🧩 *GAME TEBAK GAMBAR*\n\nTebak arti dari gambar di atas!\n🎁 Hadiah: *Rp 2,000*\n⏱️ Waktu menjawab: *60 Detik*.\n\n_Ketik jawabanmu langsung di chat tanpa prefix!_` }, { quoted: m });
                } catch (e) {
                    console.error(e);
                }
                break;
            }

            case 'asahotak': {
                if (global.tebak[from]) return sock.sendMessage(from, { text: 'Masih ada kuis yang belum terjawab di grup ini!' }, { quoted: m });
                try {
                    await replyWait();
                    let res = await getJson('https://api-faa.my.id/faa/asahotak');
                    if (!res || !res.soal) return sock.sendMessage(from, { text: 'Gagal mengambil data kuis.' }, { quoted: m });
                    
                    global.tebak[from] = {
                        jawaban: res.jawaban,
                        hadiah: 1500,
                        timeout: setTimeout(() => {
                            if (global.tebak[from]) {
                                sock.sendMessage(from, { text: `⏰ *WAKTU HABIS!*\nJawaban yang benar adalah: *${global.tebak[from].jawaban}*` });
                                delete global.tebak[from];
                            }
                        }, 60000)
                    };
                    
                    await sock.sendMessage(from, { text: `🧠 *GAME ASAH OTAK*\n\n*Soal:* ${res.soal}\n\n🎁 Hadiah: *Rp 1,500*\n⏱️ Waktu: *60 Detik*.\n\n_Langsung ketik jawabanmu di chat ya!_` }, { quoted: m });
                } catch (e) {}
                break;
            }

            case 'cekidch':
            case 'idch': {
                const input = text || quotedText;
                if (!input) return sock.sendMessage(from, { text: "⚠️ Masukkan minimal 1 link channel WhatsApp!" }, { quoted: m });
                
                await replyWait();
                const links = input.split(/\s+/).slice(0, 10);
                let captionArr = [];

                for (let link of links) {
                    if (!link.includes("https://whatsapp.com/channel/")) {
                        captionArr.push(`[ ! ] Link tidak valid: ${link}`);
                        continue;
                    }
                    let idPart = link.split('https://whatsapp.com/channel/')[1];
                    try {
                        let res = await sock.newsletterMetadata("invite", idPart);
                        captionArr.push(
                            `*${res.name || "Tanpa Nama"}*\n` +
                            `• ID Channel: ${res.id}\n` +
                            `• Pengikut: ${res.subscribers || 0}\n` +
                            `• Verifikasi: ${res.verification || "–"}\n` +
                            `• State: ${res.state || "–"}\n`
                        );
                    } catch (err) {
                        captionArr.push(`[ x ] Gagal cek channel: ${link}`);
                    }
                }
                await sock.sendMessage(from, { text: captionArr.join("\n\n") }, { quoted: m });
                break;
            }

            case 'createch':
            case 'createchannel': {
                if (!isOwner) return sock.sendMessage(from, { text: "Perintah ini khusus Owner Bot saja!" }, { quoted: m });
                if (!text) return sock.sendMessage(from, { text: "📛 *Gunakan format:*\n.createch <nama>|<deskripsi>" }, { quoted: m });

                let [name, desc] = text.split("|");
                if (!name) return sock.sendMessage(from, { text: "❌ Harap tuliskan nama channel." }, { quoted: m });
                desc = desc ? desc.trim() : "Tidak ada deskripsi.";

                await replyWait();
                await react("👁️‍🗨️");

                let imageUrl = "https://files.catbox.moe/xpntd8.jpg"; 
                let currentMime = m.quoted ? Object.keys(m.quoted.quotedMessage)[0] : msgType;

                if (/imageMessage/.test(currentMime)) {
                    try {
                        let targetMedia = m.quoted ? m.quoted.quotedMessage.imageMessage : m.message.imageMessage;
                        let mediaBuffer = await downloadMedia(targetMedia, 'image');
                        let uploadedUrl = await uploadTelegraph(mediaBuffer, `avatar_${Date.now()}.jpg`);
                        if (uploadedUrl) imageUrl = uploadedUrl;
                    } catch (e) {
                        console.error(e);
                    }
                }

                try {
                    const newsletter = await sock.newsletterCreate(name.trim(), desc, { url: imageUrl });
                    const invite = newsletter?.invite || "❌ Tidak tersedia";
                    const id = newsletter?.id || "❓";
                    let bufferImg = await getBuffer(imageUrl);

                    await sock.sendMessage(from, {
                        text: `✅ *Channel Berhasil Dibuat!*\n\n📡 *Nama:* ${name}\n📝 *Deskripsi:* ${desc}\n🆔 *ID:* ${id}\n🔗 *Link:* https://whatsapp.com/channel/${invite}`,
                        contextInfo: {
                            externalAdReply: {
                                title: name,
                                body: "Channel berhasil dibuat via RIJAL-MULTI DEVICE System",
                                sourceUrl: `https://whatsapp.com/channel/${invite}`,
                                thumbnail: bufferImg,
                                mediaType: 1,
                                renderLargerThumbnail: true,
                            },
                        },
                    }, { quoted: m });
                } catch (err) {
                    console.error(err);
                    sock.sendMessage(from, { text: "✖️ *Gagal membuat channel.* Akun nomor bot belum memenuhi syarat fitur WhatsApp." }, { quoted: m });
                }
                break;
            }

            case 'hidetag':
            case 'ht': {
                if (!isGroup) return sock.sendMessage(from, { text: "Fitur ini hanya untuk di dalam grup!" }, { quoted: m });
                if (!isAdmins && !isOwner) return sock.sendMessage(from, { text: "Hanya Admin grup yang bisa hidetag!" }, { quoted: m });
                
                let message = text || quotedText;
                if (!message) return sock.sendMessage(from, { text: 'Kirim teks atau reply pesan untuk dihidetag.' }, { quoted: m });

                await replyWait();
                let member = participants.map(u => u.id);
                await sock.sendMessage(from, { text: message, mentions: member });
                break;
            }

            case 'promote': {
                if (!isGroup) return sock.sendMessage(from, { text: "Fitur ini khusus Grup!" }, { quoted: m });
                if (!isAdmins && !isOwner) return sock.sendMessage(from, { text: "Kamu bukan admin!" }, { quoted: m });
                if (!isBotAdmins) return sock.sendMessage(from, { text: "Jadikan bot sebagai admin terlebih dahulu!" }, { quoted: m });

                let user = m.quoted?.sender || m.mentionedJid?.[0] || (args[0] ? args[0].replace(/[^0-9]/g, '') + '@s.whatsapp.net' : null);
                if (!user) return sock.sendMessage(from, { text: 'Tag atau reply user yang mau di-promote.' }, { quoted: m });

                await replyWait();
                await sock.groupParticipantsUpdate(from, [user], 'promote');
                await sock.sendMessage(from, { text: `✅ Berhasil menaikkan @${user.split('@')[0]} menjadi admin grup.`, mentions: [user] }, { quoted: m });
                break;
            }

            case 'demote': {
                if (!isGroup) return sock.sendMessage(from, { text: "Fitur ini khusus Grup!" }, { quoted: m });
                if (!isAdmins && !isOwner) return sock.sendMessage(from, { text: "Kamu bukan admin!" }, { quoted: m });
                if (!isBotAdmins) return sock.sendMessage(from, { text: "Jadikan bot sebagai admin terlebih dahulu!" }, { quoted: m });

                let user = m.quoted?.sender || m.mentionedJid?.[0] || (args[0] ? args[0].replace(/[^0-9]/g, '') + '@s.whatsapp.net' : null);
                if (!user) return sock.sendMessage(from, { text: 'Tag atau reply user yang mau di-demote.' }, { quoted: m });

                await replyWait();
                await sock.groupParticipantsUpdate(from, [user], 'demote');
                await sock.sendMessage(from, { text: `⬇️ Berhasil menurunkan @${user.split('@')[0]} dari admin grup.`, mentions: [user] }, { quoted: m });
                break;
            }

            case 'kick': {
                if (!isGroup) return sock.sendMessage(from, { text: "Fitur ini khusus Grup!" }, { quoted: m });
                if (!isAdmins && !isOwner) return sock.sendMessage(from, { text: "Kamu bukan admin!" }, { quoted: m });
                if (!isBotAdmins) return sock.sendMessage(from, { text: "Jadikan bot sebagai admin terlebih dahulu!" }, { quoted: m });

                let user = m.quoted?.sender || m.mentionedJid?.[0] || (args[0] ? args[0].replace(/[^0-9]/g, '') + '@s.whatsapp.net' : null);
                if (!user) return sock.sendMessage(from, { text: 'Tag atau reply user yang mau dikeluarkan.' }, { quoted: m });
                if (user.split('@')[0] === sender) return sock.sendMessage(from, { text: 'Gak bisa mengeluarkan diri sendiri!' }, { quoted: m });

                await replyWait();
                await sock.groupParticipantsUpdate(from, [user], 'remove');
                await sock.sendMessage(from, { text: `Berhasil mengeluarkan @${user.split('@')[0]} dari grup.`, mentions: [user] }, { quoted: m });
                break;
            }

            case 'ig':
            case 'igdl': {
                const input = quotedText ? quotedText : text;
                const regex = /(https?:\/\/(?:www\.)?instagram\.com\/(p|reel)\/[a-zA-Z0-9_-]+\/?)/;
                const parseUrl = input?.match(regex)?.[0];

                if (!parseUrl) return sock.sendMessage(from, { text: `Ketik URL Instagram secara benar.\nContoh: *${prefix + command} https://www.instagram.com/reel/xxxxx*` }, { quoted: m });

                try {
                    await replyWait(); await react('🕒');
                    const res = await igdl(parseUrl);
                    if (!res || res.error) return sock.sendMessage(from, { text: 'Gagal mengambil konten dari Instagram~' }, { quoted: m });

                    const result = res.info;
                    if (res.media_type === 'photo') {
                        for (let item of result) await sock.sendMessage(from, { image: { url: item.url } }, { quoted: m });
                    } else {
                        await sock.sendMessage(from, { video: { url: result[0].url }, caption: 'Sukses!' }, { quoted: m });
                    }
                    await react('✅');
                } catch (err) {
                    await react('❌');
                }
                break;
            }

            case 'tt':
            case 'tiktok': {
                const input = quotedText ? quotedText : text;
                if (!input) return sock.sendMessage(from, { text: `Contoh:\n${prefix + command} https://vt.tiktok.com/xxxx` }, { quoted: m });
                
                try {
                    await replyWait(); await react('✨');
                    let url = input;
                    if (!/^https?:\/\//i.test(input)) url = await searchTikTok(input);

                    const res = await getTikTok(url);
                    const caption = `# *TIKTOK DOWNLOADER*\n\n> *Judul*: ${res.title || '-'}\n> *Views*: ${formatNumber(res.play_count || 0)}`;

                    if (Array.isArray(res.images) && res.images.length > 0) {
                        for (const img of res.images) await sock.sendMessage(from, { image: { url: img } }, { quoted: m });
                    } else if (res.play) {
                        await sock.sendMessage(from, { video: { url: res.play }, caption }, { quoted: m });
                    }
                    await react('✅');
                } catch (e) {
                    await react('❌');
                }
                break;
            }

            case 'slot': {
                let user = global.db.data.users[sender];
                if (args.length < 1 || isNaN(args[0]) || args[0] <= 0) return sock.sendMessage(from, { text: `Format: *${prefix}${command} [jumlah taruhan]*` }, { quoted: m });

                let count = parseInt(args[0]);
                if (user.money < count) return sock.sendMessage(from, { text: 'Uang kamu tidak cukup.' }, { quoted: m });

                try {
                    await replyWait();
                    let symbols = ['🍊', '🍇', '🍉', '🍌', '🍍'];
                    let spins = Array.from({ length: 9 }, () => pickRandom(symbols));
                    user.money -= count;

                    let isWin = spins[3] === spins[4] && spins[4] === spins[5];
                    let reward = isWin ? count * 3 : 0;
                    user.money += reward;

                    let resText = `*🎰 VIRTUAL SLOTS 🎰*\n\n${spins.slice(0, 3).join('|')}\n${spins.slice(3, 6).join('|')} <<==\n${spins.slice(6).join('|')}\n\n*${isWin ? 'JACKPOT 🥳' : 'KALAH 🥶'}*\nSaldo Anda: Rp ${user.money.toLocaleString()}`;
                    await sock.sendMessage(from, { text: resText }, { quoted: m });
                } catch (e) {}
                break;
            }

            case 'suitpvp': {
                if (!isGroup) return sock.sendMessage(from, { text: 'Hanya bisa di dalam grup!' }, { quoted: m });
                
                let who;
                if (m.mentionedJid && m.mentionedJid[0]) {
                    who = m.mentionedJid[0];
                } else if (args[0]) {
                    let cleanNum = args[0].replace(/[^0-9]/g, '');
                    if (cleanNum.length >= 10) { 
                        who = cleanNum + '@s.whatsapp.net';
                    }
                }

                if (!who) return sock.sendMessage(from, { text: 'Tag atau sebut orang yang ingin ditantang!' }, { quoted: m });
                if (who === rawSender) return sock.sendMessage(from, { text: 'Gak bisa menantang diri sendiri!' }, { quoted: m });

                let id = "suit_" + (new Date() * 1);
                sock.suit[id] = {
                    id, p: rawSender, p2: who, status: "wait",
                    asal: from, timeout: 60000, poin: 500, poin_lose: -100,
                    waktu: setTimeout(() => { 
                        if (sock.suit[id]) {
                            sock.sendMessage(from, { text: `⏰ Waktu tantangan suit telah habis!` });
                            delete sock.suit[id]; 
                        }
                    }, 60000)
                };
                
                await sock.sendMessage(from, { text: `@${sender} menantang @${who.split('@')[0]} main suit.\n\nKetik *terima* / *gas* untuk mulai!`, mentions: [rawSender, who] }, { quoted: m });
                break;
            }

            case 'brat': {
                let shortcut = quotedText ? quotedText : text;
                if (!shortcut) return sock.sendMessage(from, { text: `Contoh: ${prefix}brat halo` }, { quoted: m });
                try {
                    await replyWait(); await react('🕒');
                    const rawBuffer = await getBuffer(`https://aqul-brat.hf.space?text=${encodeURIComponent(shortcut)}`);
                    const stickerBuffer = await convertToSticker(rawBuffer, false);
                    await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: m });
                    await react('✅');
                } catch (e) { await react('❌'); }
                break;
            }

            case 'brathd': {
                let shortcut = quotedText ? quotedText : text;
                if (!shortcut) return sock.sendMessage(from, { text: `Contoh: ${prefix}brathd halo` }, { quoted: m });
                try {
                    await replyWait(); await react('🕒');
                    const rawBuffer = await getBuffer(`https://api-faa.my.id/faa/brathd?text=${encodeURIComponent(shortcut)}`);
                    const stickerBuffer = await convertToSticker(rawBuffer, false);
                    await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: m });
                    await react('✅');
                } catch (e) { await react('❌'); }
                break;
            }

            case 'smeme': {
                let isMedia = /image/.test(msgType);
                let isQuotedMedia = mime && /imageMessage/.test(mime);
                
                if (!isMedia && !isQuotedMedia) return sock.sendMessage(from, { text: `Kirim atau reply gambar dengan caption: *${prefix}smeme teks atas | teks bawah*` }, { quoted: m });
                
                let shortcut = text || quotedText || '';
                let [atas, bawah] = shortcut.split('|');
                atas = atas ? atas.trim() : '_';
                bawah = bawah ? bawah.trim() : '_';

                try {
                    await replyWait(); await react('🕒');
                    let targetMessage = isMedia ? m.message : quoted.quotedMessage;
                    let targetType = isMedia ? msgType : Object.keys(quoted.quotedMessage)[0];
                    let mediaMessage = targetMessage[targetType];

                    let rawBuffer = await downloadMedia(mediaMessage, 'image');
                    let uploadedUrl = await uploadTelegraph(rawBuffer, `smeme_${Date.now()}.jpg`);
                    
                    if (!uploadedUrl) return sock.sendMessage(from, { text: "❌ Gagal mengunggah gambar ke server media." }, { quoted: m });
                    
                    let memeApiUrl = `https://api.memegen.link/images/custom/${encodeURIComponent(atas)}/${encodeURIComponent(bawah)}.png?background=${encodeURIComponent(uploadedUrl)}`;
                    let memeBuffer = await getBuffer(memeApiUrl);
                    
                    if (!memeBuffer) return sock.sendMessage(from, { text: "❌ Gagal memproses teks meme." }, { quoted: m });
                    
                    let stickerBuffer = await convertToSticker(memeBuffer, false);
                    await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: m });
                    await react('✅');
                } catch (e) { 
                    console.error(e);
                    await react('❌'); 
                }
                break;
            }

            case 's':
            case 'sticker': {
                let isMedia = /image|video/.test(msgType);
                let isQuotedMedia = mime && /imageMessage|videoMessage/.test(mime);

                if (isMedia || isQuotedMedia) {
                    try {
                        await replyWait(); await react('🕒');
                        let targetMessage = isMedia ? m.message : quoted.quotedMessage;
                        let targetType = isMedia ? msgType : Object.keys(quoted.quotedMessage)[0];
                        let mediaMessage = targetMessage[targetType];

                        let rawBuffer = await downloadMedia(mediaMessage, targetType.replace('Message', ''));
                        let stickerBuffer = await convertToSticker(rawBuffer, targetType === 'videoMessage');
                        await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: m });
                        await react('✅');
                    } catch (e) { await react('❌'); }
                } else {
                    sock.sendMessage(from, { text: 'Balas foto atau video dengan teks .s' }, { quoted: m });
                }
                break;
            }

            case 'addmoney': {
                if (!isOwner) return;
                let target = m.mentionedJid && m.mentionedJid[0] ? m.mentionedJid[0].split('@')[0] : sender;
                let nominal = parseInt(args[0]) || 10000;
                checkUserDb(target);
                global.db.data.users[target].money += nominal;
                await sock.sendMessage(from, { text: `Sukses menambahkan Rp ${nominal.toLocaleString()}` }, { quoted: m });
                break;
            }
        }
    });
}

startBot();
