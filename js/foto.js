/* Captura de fotos: GPS, data/hora, carimbo na imagem, compressao e leitura de EXIF */
(function (root) {
  const Foto = {};
  let ultimaPos = null;
  let watchId = null;
  const ouvintes = new Set();

  /* ---------------- GPS ---------------- */
  /* 3.19.13: o GPS (alta precisão) fica desligado enquanto o app está em segundo plano (tela bloqueada, câmera do
     celular aberta, outro app): antes ficava ligado a visita inteira, esquentando o iPhone e gastando bateria. */
  let querGPS = false;
  if (root.document) document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
    else if (querGPS) ligarGPS();
  });
  Foto.iniciarGPS = function () { querGPS = true; ligarGPS(); };
  function ligarGPS() {
    if (!('geolocation' in navigator) || watchId !== null || (root.document && document.visibilityState === 'hidden')) return;
    watchId = navigator.geolocation.watchPosition(
      (p) => {
        ultimaPos = { lat: p.coords.latitude, lng: p.coords.longitude, precisao: Math.round(p.coords.accuracy), em: Date.now() };
        ouvintes.forEach((f) => f(ultimaPos));
      },
      (e) => ouvintes.forEach((f) => f(null, e)),
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 60000 }
    );
  }
  Foto.pararGPS = function () {
    querGPS = false;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  };
  Foto.onGPS = (f) => { ouvintes.add(f); if (ultimaPos) f(ultimaPos); return () => ouvintes.delete(f); };
  Foto.posicaoAtual = function (maxIdadeMs) {
    if (ultimaPos && Date.now() - ultimaPos.em < (maxIdadeMs || 60000)) return Promise.resolve(ultimaPos);
    return new Promise((res) => {
      if (!('geolocation' in navigator)) return res(null);
      navigator.geolocation.getCurrentPosition(
        (p) => { ultimaPos = { lat: p.coords.latitude, lng: p.coords.longitude, precisao: Math.round(p.coords.accuracy), em: Date.now() }; res(ultimaPos); },
        () => res(ultimaPos),
        { enableHighAccuracy: true, maximumAge: 30000, timeout: 20000 }
      );
    });
  };

  /* ---------------- EXIF (DateTimeOriginal e GPS) ---------------- */
  Foto.lerExif = async function (blob) {
    try {
      const buf = new DataView(await blob.slice(0, 256 * 1024).arrayBuffer());
      if (buf.getUint16(0) !== 0xffd8) return {};
      let off = 2;
      while (off < buf.byteLength - 4) {
        const marker = buf.getUint16(off);
        const len = buf.getUint16(off + 2);
        if (marker === 0xffe1 && buf.getUint32(off + 4) === 0x45786966) return parseTiff(buf, off + 10);
        if ((marker & 0xff00) !== 0xff00) break;
        off += 2 + len;
      }
    } catch (e) { /* sem EXIF */ }
    return {};
  };

  function parseTiff(v, t0) {
    const le = v.getUint16(t0) === 0x4949;
    const u16 = (o) => v.getUint16(t0 + o, le);
    const u32 = (o) => v.getUint32(t0 + o, le);
    const out = {};
    function ifd(o) {
      const n = u16(o), tags = {};
      for (let i = 0; i < n; i++) {
        const e = o + 2 + i * 12;
        tags[u16(e)] = { type: u16(e + 2), count: u32(e + 4), valOff: e + 8 };
      }
      return tags;
    }
    const str = (t) => {
      const o = t.count > 4 ? u32(t.valOff) : t.valOff;
      let s = '';
      for (let i = 0; i < t.count - 1; i++) s += String.fromCharCode(v.getUint8(t0 + o + i));
      return s;
    };
    const rats = (t) => {
      const o = u32(t.valOff), r = [];
      for (let i = 0; i < t.count; i++) r.push(u32(o + i * 8) / (u32(o + i * 8 + 4) || 1));
      return r;
    };
    const ascii1 = (t) => String.fromCharCode(v.getUint8(t0 + t.valOff));
    const ifd0 = ifd(u32(4));
    if (ifd0[0x0112]) out.orientacao = u16(ifd0[0x0112].valOff); // 1 = normal; outros = a foto precisa ser girada para exibir
    if (ifd0[0x8769]) {
      const ex = ifd(u32(ifd0[0x8769].valOff));
      const dt = ex[0x9003] || ex[0x9004];
      if (dt) {
        const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(str(dt));
        if (m) out.dataHora = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toISOString();
      }
    }
    if (ifd0[0x8825]) {
      const g = ifd(u32(ifd0[0x8825].valOff));
      if (g[2] && g[4]) {
        const la = rats(g[2]), lo = rats(g[4]);
        let lat = la[0] + la[1] / 60 + la[2] / 3600, lng = lo[0] + lo[1] / 60 + lo[2] / 3600;
        if (g[1] && ascii1(g[1]) === 'S') lat = -lat;
        if (g[3] && ascii1(g[3]) === 'W') lng = -lng;
        if (isFinite(lat) && isFinite(lng) && (lat || lng)) { out.lat = lat; out.lng = lng; }
      }
    }
    return out;
  }

  /* ---------------- Carimbo + compressao ---------------- */
  const MES_ABREV = ['jan.', 'fev.', 'mar.', 'abr.', 'mai.', 'jun.', 'jul.', 'ago.', 'set.', 'out.', 'nov.', 'dez.'];
  Foto.textoDataHora = function (iso) {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return d.getDate() + ' de ' + MES_ABREV[d.getMonth()] + ' de ' + d.getFullYear() + ', ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  };
  Foto.textoCoord = (lat, lng) => (lat === null || lat === undefined ? '' : lat.toFixed(6) + ', ' + lng.toFixed(6));

  async function carregarImagem(blob) {
    if (root.createImageBitmap) {
      try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { /* fallback */ }
    }
    return new Promise((res, rej) => {
      const img = new Image();
      const u = URL.createObjectURL(blob);
      img.onload = () => { URL.revokeObjectURL(u); res(img); };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Não foi possível ler a imagem.')); };
      img.src = u;
    });
  }

  /**
   * Processa a foto: redimensiona (máx. 2000 px; 3000 px em "alta qualidade"), aplica carimbo (opcional) e gera JPEG.
   * @returns {Promise<{blob, largura, altura, miniatura}>}
   */
  // qualidade das fotos (preferência de cada aparelho, em Ajustes › Aparência e câmera)
  // máxima: resolução original (até 16 megapixels — limite seguro de memória do iPhone para desenhar a foto),
  // compressão mínima e cores originais (P3, as cores "vivas" dos celulares novos)
  Foto.QUALIDADES = {
    normal: { maxLado: 2000, qualidade: 0.82 },
    alta: { maxLado: 3000, qualidade: 0.9 },
    maxima: { maxLado: 0, maxPixels: 16000000, qualidade: 0.95, p3: true },
  };
  Foto.qualidadeAtual = function () {
    // sem escolha no aparelho: Alta (antes era Normal — 2000 px e mais compressão, o que piorava as fotos)
    try { const q = localStorage.getItem('foto_qualidade'); return Foto.QUALIDADES[q] ? q : 'alta'; } catch (e) { return 'alta'; }
  };
  // contexto de desenho nas cores P3 quando o navegador permite (senão, o comum)
  function contexto2d(cv, p3) {
    if (p3) { try { const g = cv.getContext('2d', { colorSpace: 'display-p3' }); if (g) return g; } catch (e) { /* navegador antigo */ } }
    return cv.getContext('2d');
  }
  /* Foto da galeria SEM carimbo: guarda o arquivo original, sem recomprimir (nenhuma perda). Só quando é
     JPEG, já está "em pé" (sem giro no EXIF) e cabe no limite de memória (16 MP). Senão, devolve null. */
  Foto.original = async function (arquivo, exif) {
    try {
      if (!/^image\/jpe?g$/i.test(arquivo.type || '') || (exif && exif.orientacao && exif.orientacao !== 1)) return null;
      const bm = await createImageBitmap(arquivo);
      const w = bm.width, h = bm.height;
      if (!w || !h || w * h > 16000000) { if (bm.close) bm.close(); return null; }
      const tw = 240, th = Math.round(h * (tw / w));
      const cm = document.createElement('canvas'); cm.width = tw; cm.height = th;
      const g = cm.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bm, 0, 0, tw, th);
      if (bm.close) bm.close();
      const blob = arquivo.slice(0, arquivo.size, 'image/jpeg');
      const miniatura = cm.toDataURL('image/jpeg', 0.55);
      cm.width = cm.height = 0;
      return { blob, largura: w, altura: h, miniatura, original: true };
    } catch (e) { return null; }
  };
  /* largura e altura gravadas no JPEG (sem decodificar a imagem) */
  async function dimsJpeg(blob) {
    try {
      const b = new Uint8Array(await blob.slice(0, 1024 * 1024).arrayBuffer());
      if (b[0] !== 0xff || b[1] !== 0xd8) return null;
      let off = 2;
      while (off + 9 < b.length) {
        if (b[off] !== 0xff) { off++; continue; }
        const mk = b[off + 1];
        if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0xff) { off += mk === 0xff ? 1 : 2; continue; }
        const len = (b[off + 2] << 8) | b[off + 3];
        if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { h: (b[off + 5] << 8) | b[off + 6], w: (b[off + 7] << 8) | b[off + 8] };
        if (mk === 0xda) return null;
        off += 2 + len;
      }
    } catch (e) { /* */ }
    return null;
  }
  /* 3.19.13: foto grande (ex.: 12 a 48 MP do iPhone) já é decodificada no tamanho final. Antes a imagem inteira
     ia para a memória (até ~200 MB) e o iPhone, com a câmera recém-fechada, podia derrubar o app
     ("Um problema ocorreu repetidamente") e a foto se perdia. */
  async function carregarReduzida(arquivo, opcoes) {
    if (!root.createImageBitmap || !/jpe?g/i.test(arquivo.type || 'image/jpeg')) return null;
    const dim = await dimsJpeg(arquivo);
    if (!dim || !dim.w || !dim.h) return null;
    const ex = await Foto.lerExif(arquivo);
    const troca = ex.orientacao >= 5 && ex.orientacao <= 8;
    const ow = troca ? dim.h : dim.w, oh = troca ? dim.w : dim.h;
    const esc = opcoes.maxLado ? opcoes.maxLado / Math.max(ow, oh) : Math.sqrt((opcoes.maxPixels || 16000000) / (ow * oh));
    if (!(esc < 0.9)) return null;
    const rw = Math.round(ow * esc), rh = Math.round(oh * esc);
    let bm = null;
    try { bm = await createImageBitmap(arquivo, { imageOrientation: 'from-image', resizeWidth: rw, resizeHeight: rh, resizeQuality: 'high' }); } catch (e) { return null; }
    if (bm.width === rw && bm.height === rh) return bm;
    if (bm.width === ow && bm.height === oh) return bm; // o navegador ignorou o tamanho: é a imagem inteira, em pé (como antes)
    if (bm.close) bm.close(); // reduziu antes de girar: não serve
    return null;
  }
  Foto.processar = async function (arquivo, opcoes) {
    opcoes = Object.assign({}, Foto.QUALIDADES[Foto.qualidadeAtual()], opcoes || {});
    const img = (await carregarReduzida(arquivo, opcoes).catch(() => null)) || await carregarImagem(arquivo);
    const iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
    // giro para acompanhar a posicao do celular no momento da foto (angulo da tela: 0, 90, 180, 270)
    let giro = 0;
    const ang = opcoes.angulo;
    if ((ang === 90 || ang === 270) && ih > iw) giro = ang === 90 ? -90 : 90;
    const esc = opcoes.maxLado ? Math.min(1, opcoes.maxLado / Math.max(iw, ih))
      : Math.min(1, Math.sqrt((opcoes.maxPixels || 16000000) / Math.max(1, iw * ih)));
    const arred = opcoes.maxLado ? Math.round : Math.floor; // limite de megapixels: nunca passa do limite por arredondamento
    const dw = arred(iw * esc), dh = arred(ih * esc);
    const w = giro ? dh : dw, h = giro ? dw : dh;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = contexto2d(cv, opcoes.p3);
    // redução com o melhor filtro do navegador (menos serrilhado e mais nitidez nos detalhes finos)
    g.imageSmoothingEnabled = true;
    try { g.imageSmoothingQuality = 'high'; } catch (e) { /* navegador antigo */ }
    if (giro) {
      g.save();
      g.translate(w / 2, h / 2);
      g.rotate(giro * Math.PI / 180);
      g.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      g.restore();
    } else g.drawImage(img, 0, 0, w, h);
    if (img.close) img.close(); // já está no canvas: libera a memória antes de gerar o JPEG
    let faixa = null;
    if (opcoes.carimbo) {
      const linhas = opcoes.carimbo.filter(Boolean);
      const fs = Math.max(14, Math.round(Math.min(w, h) * 0.034));
      g.font = '600 ' + fs + 'px Roboto, Arial, sans-serif';
      // 3.19.12: guarda o pedaço da foto que fica atrás do nome da obra (última linha), antes de escrever.
      // Se a foto for movida para outra obra, ele volta no lugar e o nome novo é escrito sem deixar marca.
      if (opcoes.nomeObra && linhas.length >= 3 && linhas[linhas.length - 1] === opcoes.nomeObra) {
        try { faixa = await recortarFaixa(cv, g, w, h, opcoes.nomeObra, opcoes.p3); } catch (e) { faixa = null; }
      }
      g.textAlign = 'right';
      g.textBaseline = 'bottom';
      const pad = Math.round(fs * 0.7);
      let y = h - pad;
      for (let i = linhas.length - 1; i >= 0; i--) {
        const t = linhas[i];
        g.lineWidth = Math.max(2, fs / 7);
        g.strokeStyle = 'rgba(0,0,0,0.75)';
        g.strokeText(t, w - pad, y);
        g.fillStyle = '#ffffff';
        g.fillText(t, w - pad, y);
        y -= Math.round(fs * 1.25);
      }
    }
    let blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', opcoes.qualidade || 0.82));
    // o iPhone pode devolver imagem vazia quando falta memória: melhor avisar agora do que ficar sem foto no Drive
    if (!blob || !blob.size) { cv.width = cv.height = 0; if (img.close) img.close(); throw new Error('Não foi possível gerar a imagem da foto (memória do aparelho). Feche outros apps e tente de novo.'); }
    if (faixa) { try { blob = await Foto.embutirFaixa(blob, faixa); } catch (e) { /* segue sem a faixa */ } }
    // miniatura
    const tw = 240, th = Math.round(h * (tw / w));
    const cm = document.createElement('canvas');
    cm.width = tw; cm.height = th;
    cm.getContext('2d').drawImage(cv, 0, 0, tw, th);
    const miniatura = cm.toDataURL('image/jpeg', 0.55);
    if (img.close) img.close();
    // libera a memória das imagens já (no iPhone ela só voltava "quando der", e numa visita longa acabava)
    cv.width = cv.height = 0; cm.width = cm.height = 0;
    return { blob, largura: w, altura: h, miniatura };
  };

  /* ---------------- 3.19.12: trocar o nome da obra no carimbo ---------------- */
  /* Geometria do carimbo (a mesma de Foto.processar): a última linha é o nome da obra. */
  function geoCarimbo(w, h) {
    const fs = Math.max(14, Math.round(Math.min(w, h) * 0.034));
    const pad = Math.round(fs * 0.7), lw = Math.max(2, fs / 7), y = h - pad;
    return { fs, pad, lw, y, y0: Math.max(0, Math.floor(y - fs * 1.02 - lw)), y1: Math.min(h, Math.ceil(y + fs * 0.28 + lw)) };
  }
  const blobDoCanvas = (cv, q) => new Promise((res) => cv.toBlob(res, 'image/jpeg', q));
  async function recortarFaixa(cv, g, w, h, nome, p3) {
    const G = geoCarimbo(w, h);
    const tw = g.measureText(nome).width;
    // do começo do nome (com folga) até a borda; no mínimo 65% da largura, para caber um nome maior depois
    const x = Math.max(0, Math.floor(Math.min(w - G.pad - tw - G.lw * 2 - G.fs * 0.5, w * 0.35)));
    const fw = w - x, fh = G.y1 - G.y0;
    if (fw < 8 || fh < 8) return null;
    const c = document.createElement('canvas'); c.width = fw; c.height = fh;
    contexto2d(c, p3).drawImage(cv, x, G.y0, fw, fh, 0, 0, fw, fh);
    const blob = await blobDoCanvas(c, 0.9);
    c.width = c.height = 0;
    return blob && blob.size ? { blob, x, y: G.y0, w: fw, h: fh } : null;
  }
  /* A faixa vai dentro do próprio arquivo JPEG (segmentos APP15, ignorados pelos visualizadores):
     viaja junto com a foto para o Drive e para os outros aparelhos, sem arquivo a mais. */
  const FX = [70, 73, 83, 67, 70, 88, 0]; // "FISCFX\0"
  Foto.embutirFaixa = async function (blob, fx) {
    const jpg = new Uint8Array(await blob.arrayBuffer());
    if (jpg[0] !== 0xff || jpg[1] !== 0xd8) return blob;
    const dados = new Uint8Array(await fx.blob.arrayBuffer());
    const meta = new TextEncoder().encode(JSON.stringify({ v: 1, x: fx.x, y: fx.y, w: fx.w, h: fx.h }));
    const MAX = 65000, partes = [meta];
    for (let i = 0; i < dados.length; i += MAX) partes.push(dados.subarray(i, i + MAX));
    if (partes.length > 250) return blob;
    const segs = partes.map((p, k) => {
      const len = 2 + FX.length + 2 + p.length;
      const s = new Uint8Array(2 + len);
      s.set([0xff, 0xef, len >> 8, len & 255], 0); s.set(FX, 4); s[4 + FX.length] = k; s[5 + FX.length] = partes.length; s.set(p, 6 + FX.length);
      return s;
    });
    // depois do SOI (e do APP0/JFIF, que precisa vir logo após o SOI)
    let pos = 2;
    if (jpg[2] === 0xff && jpg[3] === 0xe0) pos = 4 + ((jpg[4] << 8) | jpg[5]);
    return new Blob([jpg.subarray(0, pos), ...segs, jpg.subarray(pos)], { type: 'image/jpeg' });
  };
  Foto.lerFaixa = async function (blob) {
    try {
      const b = new Uint8Array(await blob.slice(0, 4 * 1024 * 1024).arrayBuffer());
      if (b[0] !== 0xff || b[1] !== 0xd8) return null;
      const partes = []; let total = 0, off = 2;
      while (off + 4 <= b.length && b[off] === 0xff) {
        const mk = b[off + 1];
        if (mk === 0xda || mk === 0xd9) break; // início da imagem: acabaram os segmentos
        const len = (b[off + 2] << 8) | b[off + 3];
        if (mk === 0xef && len > 2 + FX.length + 2 && FX.every((c, i) => b[off + 4 + i] === c)) {
          const k = b[off + 4 + FX.length]; total = b[off + 5 + FX.length];
          partes[k] = b.slice(off + 6 + FX.length, off + 2 + len);
        }
        off += 2 + len;
      }
      if (!total || partes.length !== total || partes.some((p) => !p)) return null;
      const meta = JSON.parse(new TextDecoder().decode(partes[0]));
      return { x: meta.x, y: meta.y, w: meta.w, h: meta.h, blob: new Blob(partes.slice(1), { type: 'image/jpeg' }) };
    } catch (e) { return null; }
  };
  const temP3 = async (blob) => { try { return /Display P3/.test(new TextDecoder('latin1').decode(await blob.slice(0, 65536).arrayBuffer())); } catch (e) { return false; } };

  /* Apaga as letras do carimbo na linha do nome, da coluna xIni para a esquerda: acha os pixels brancos com
     contorno escuro (as letras), alarga para cobrir o contorno e preenche com a cor do fundo ao redor
     ("push-pull": médias em escalas cada vez maiores). Devolve false se não achou letras. */
  function apagarLetras(g, w, h, G, xIni, folgaInicial, xFim) {
    const rx0 = 0, ry0 = G.y0, RW = Math.min(w, Math.ceil(xFim)), RH = h - ry0;
    if (RW < 4 || RH < 4) return false;
    const img = g.getImageData(rx0, ry0, RW, RH), p = img.data;
    const BH = G.y1 - G.y0; // linhas da faixa do nome (dentro da região)
    const Rd = Math.ceil(G.lw) + 2, R = Math.ceil(G.lw) + 3;
    const N = RW * BH, escuro = new Uint8Array(N), branco = new Uint8Array(N);
    for (let j = 0; j < BH; j++) for (let i = 0; i < RW; i++) {
      const q = j * RW + i, k = q * 4, mn = Math.min(p[k], p[k + 1], p[k + 2]), mx = Math.max(p[k], p[k + 1], p[k + 2]);
      if (mn > 175) branco[q] = 1; else if (mx < 100) escuro[q] = 1;
    }
    const dilatar = (src, r) => {
      const a = new Uint8Array(N), out = new Uint8Array(N);
      for (let j = 0; j < BH; j++) { let u = -1e9; for (let i = 0; i < RW; i++) { if (src[j * RW + i]) u = i; if (i - u <= r) a[j * RW + i] = 1; } u = 1e9; for (let i = RW - 1; i >= 0; i--) { if (src[j * RW + i]) u = i; if (u - i <= r) a[j * RW + i] = 1; } }
      for (let i = 0; i < RW; i++) { let u = -1e9; for (let j = 0; j < BH; j++) { if (a[j * RW + i]) u = j; if (j - u <= r) out[j * RW + i] = 1; } u = 1e9; for (let j = BH - 1; j >= 0; j--) { if (a[j * RW + i]) u = j; if (u - j <= r) out[j * RW + i] = 1; } }
      return out;
    };
    const perto = dilatar(escuro, Rd);
    const letra = new Uint8Array(N), col = new Uint8Array(RW);
    for (let q = 0; q < N; q++) if (branco[q] && perto[q]) { letra[q] = 1; col[q % RW] = 1; }
    // de xIni para a esquerda: começa nas primeiras letras e para num vão maior que 1,5 letra
    const ini = Math.min(RW - 1, Math.floor(xIni));
    let ult = -1;
    for (let x = ini; x >= 0; x--) {
      if (col[x]) ult = x;
      else if (ult < 0 && ini - x > folgaInicial) return false;
      else if (ult >= 0 && ult - x > G.fs * 1.5) break;
    }
    if (ult < 0) return false;
    const xEsq = ult;
    for (let q = 0; q < N; q++) { const x = q % RW; if (x < xEsq - 2 || x > ini) letra[q] = 0; }
    const m = dilatar(letra, R);
    for (let q = 0; q < N; q++) if (m[q] && (q % RW) > ini + 1) m[q] = 0; // não mexe na faixa já devolvida
    // máscara na região inteira (linhas abaixo da faixa ficam livres: são só fundo)
    const mask = new Uint8Array(RW * RH); mask.set(m.subarray(0, N), 0);
    // push-pull
    const niv = []; let cw = RW, ch = RH;
    const C0 = new Float32Array(RW * RH * 3), W0 = new Float32Array(RW * RH);
    for (let q = 0; q < RW * RH; q++) if (!mask[q]) { W0[q] = 1; C0[q * 3] = p[q * 4]; C0[q * 3 + 1] = p[q * 4 + 1]; C0[q * 3 + 2] = p[q * 4 + 2]; }
    niv.push({ C: C0, W: W0, cw, ch });
    while (cw > 1 || ch > 1) {
      const nw = Math.max(1, Math.ceil(cw / 2)), nh = Math.max(1, Math.ceil(ch / 2)), NC = new Float32Array(nw * nh * 3), NW = new Float32Array(nw * nh), A = niv[niv.length - 1];
      for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) { const s = j * cw + i, ww = A.W[s]; if (!ww) continue; const d = (j >> 1) * nw + (i >> 1); NW[d] += ww; NC[d * 3] += A.C[s * 3] * ww; NC[d * 3 + 1] += A.C[s * 3 + 1] * ww; NC[d * 3 + 2] += A.C[s * 3 + 2] * ww; }
      for (let d = 0; d < nw * nh; d++) if (NW[d]) { NC[d * 3] /= NW[d]; NC[d * 3 + 1] /= NW[d]; NC[d * 3 + 2] /= NW[d]; NW[d] = Math.min(1, NW[d]); }
      niv.push({ C: NC, W: NW, cw: nw, ch: nh }); cw = nw; ch = nh;
    }
    for (let L = niv.length - 2; L >= 0; L--) {
      const A = niv[L], B = niv[L + 1];
      for (let j = 0; j < A.ch; j++) for (let i = 0; i < A.cw; i++) {
        const s = j * A.cw + i, ww = A.W[s]; if (ww >= 1) continue;
        const fx = Math.min(B.cw - 1, Math.max(0, (i - 0.5) / 2)), fy = Math.min(B.ch - 1, Math.max(0, (j - 0.5) / 2));
        const ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy, ix2 = Math.min(B.cw - 1, ix + 1), iy2 = Math.min(B.ch - 1, iy + 1);
        for (let c = 0; c < 3; c++) {
          const v = (B.C[(iy * B.cw + ix) * 3 + c] * (1 - ax) + B.C[(iy * B.cw + ix2) * 3 + c] * ax) * (1 - ay) + (B.C[(iy2 * B.cw + ix) * 3 + c] * (1 - ax) + B.C[(iy2 * B.cw + ix2) * 3 + c] * ax) * ay;
          A.C[s * 3 + c] = A.C[s * 3 + c] * ww + v * (1 - ww);
        }
        A.W[s] = 1;
      }
    }
    // um pouco de granulado, para o preenchimento não ficar liso demais
    const T = niv[0].C; let sem = 12345; const rnd = () => ((sem = (sem * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5);
    for (let q = 0; q < RW * RH; q++) if (mask[q]) { const n = rnd() * 16; p[q * 4] = T[q * 3] + n; p[q * 4 + 1] = T[q * 3 + 1] + n; p[q * 4 + 2] = T[q * 3 + 2] + n; }
    g.putImageData(img, rx0, ry0);
    return true;
  }

  /**
   * Troca o nome da obra (última linha do carimbo). Com a faixa original guardada na foto (3.19.12 em diante),
   * ela volta no lugar e não fica marca; nas fotos antigas, as letras são apagadas e o fundo preenchido.
   * @returns {Promise<{blob, miniatura, largura, altura, semMarca}|null>} null = não achou o nome no carimbo
   */
  Foto.trocarNomeCarimbo = async function (blob, novo) {
    const fx = await Foto.lerFaixa(blob);
    const p3 = await temP3(blob);
    const img = await carregarImagem(blob);
    const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = contexto2d(cv, p3);
    try { g.willReadFrequently = true; } catch (e) { /* */ }
    g.drawImage(img, 0, 0);
    if (img.close) img.close();
    const G = geoCarimbo(w, h);
    let ok = false, semMarca = false;
    if (fx && fx.x >= 0 && fx.y >= 0 && fx.x + fx.w <= w && fx.y + fx.h <= h) {
      const im2 = await carregarImagem(fx.blob);
      g.drawImage(im2, fx.x, fx.y, fx.w, fx.h);
      if (im2.close) im2.close();
      ok = true; semMarca = true;
      // nome atual maior que a faixa (foto já movida antes para uma obra de nome comprido): apaga o que sobrou à esquerda
      if (fx.x > 0 && apagarLetras(g, w, h, G, fx.x - 1, G.fs * 0.6, fx.x + G.fs)) semMarca = false;
    } else {
      ok = apagarLetras(g, w, h, G, w - G.pad + G.lw * 2 + 2, G.fs * 3, w);
    }
    if (!ok) { cv.width = cv.height = 0; return null; }
    g.font = '600 ' + G.fs + 'px Roboto, Arial, sans-serif';
    g.textAlign = 'right'; g.textBaseline = 'bottom';
    g.lineWidth = G.lw; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(novo, w - G.pad, G.y);
    g.fillStyle = '#ffffff'; g.fillText(novo, w - G.pad, G.y);
    let out = await blobDoCanvas(cv, 0.92);
    if (!out || !out.size) { cv.width = cv.height = 0; throw new Error('Não foi possível gerar a imagem (memória do aparelho).'); }
    if (fx) { try { out = await Foto.embutirFaixa(out, fx); } catch (e) { /* */ } }
    const tw = 240, th = Math.round(h * (tw / w));
    const cm = document.createElement('canvas'); cm.width = tw; cm.height = th;
    cm.getContext('2d').drawImage(cv, 0, 0, tw, th);
    const miniatura = cm.toDataURL('image/jpeg', 0.55);
    cv.width = cv.height = 0; cm.width = cm.height = 0;
    return { blob: out, miniatura, largura: w, altura: h, semMarca };
  };

  /* Reduz uma foto para o tamanho em que ela aparece no relatório (o Word fica bem menor e é gerado mais
     rápido). Fotos já menores que o limite voltam como estão. */
  Foto.reduzir = async function (blob, maxLado, qualidade) {
    try {
      const cab = new Uint8Array(await blob.slice(0, 262144).arrayBuffer());
      let w = 0, hh = 0;
      try { const inf = root.DocGen.imageSize(cab); w = inf.w; hh = inf.h; } catch (e) { /* lê abaixo */ }
      if (w && hh && Math.max(w, hh) <= maxLado * 1.05) return blob;
      let img;
      if (w && hh && root.createImageBitmap) {
        const esc = maxLado / Math.max(w, hh);
        try { img = await createImageBitmap(blob, { resizeWidth: Math.round(w * esc), resizeHeight: Math.round(hh * esc), resizeQuality: 'high' }); } catch (e) { img = null; }
      }
      if (!img) img = await carregarImagem(blob);
      const iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
      const esc = Math.min(1, maxLado / Math.max(iw, ih));
      const cw = Math.round(iw * esc), ch = Math.round(ih * esc);
      let out;
      if (root.OffscreenCanvas) {
        const oc = new OffscreenCanvas(cw, ch); const g = oc.getContext('2d');
        g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, cw, ch);
        out = await oc.convertToBlob({ type: 'image/jpeg', quality: qualidade || 0.85 });
      } else {
        const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; const g = cv.getContext('2d');
        g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, cw, ch);
        out = await new Promise((res) => cv.toBlob(res, 'image/jpeg', qualidade || 0.85));
        cv.width = cv.height = 0;
      }
      if (img.close) img.close();
      return out && out.size && out.size < blob.size ? out : blob;
    } catch (e) { return blob; } // se der qualquer problema, usa a foto original
  };

  Foto.blobParaBase64 = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
  Foto.base64ParaBlob = (b64, mime) => {
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u], { type: mime || 'image/jpeg' });
  };

  root.Foto = Foto;
})(self);
