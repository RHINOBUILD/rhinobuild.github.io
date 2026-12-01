/******************************************************************
 * GENERADOR DE ARTE PARA VACANTES — backend para el ATS (Web.gs)
 * Saint Luke's Hospitals · RHINOBUILD
 *
 * La página https://rhinobuild.github.io/arte-vacantes/ llama a la
 * misma app web del ATS que usa /vacantes/. Este archivo agrega
 * tres acciones nuevas:
 *   - arte_estado    → verifica la clave
 *   - arte_fondo_ia  → genera un fondo con Gemini (sin texto)
 *   - arte_guardar   → guarda el arte final en Drive y lo registra
 *
 * INSTALACIÓN (proyecto de Apps Script del ATS):
 * 1) Agrega este archivo como ArteVacantes.gs.
 * 2) Propiedades del script:
 *      GEMINI_API_KEY  → API key de Gemini (AI Studio)
 *      ARTE_CLAVE      → una clave que inventes para el generador
 *      ARTE_CARPETA_ID → (opcional) ID de la carpeta de Drive destino
 *      ARTE_LIBRO_ID   → (opcional) ID del Sheets donde registrar; si
 *                        no se pone, usa el libro vinculado al script
 * 3) Al inicio de tu doPost(e), justo después de leer el body:
 *
 *      const arte = arte_router_(body);
 *      if (arte) return ContentService.createTextOutput(JSON.stringify(arte))
 *                      .setMimeType(ContentService.MimeType.JSON);
 *
 *    (body = el objeto que ya obtienes con JSON.parse(e.postData.contents))
 * 4) Implementar → Administrar implementaciones → Editar → Nueva versión
 *    (así la URL /exec se queda igual y la página sigue funcionando).
 ******************************************************************/

const ARTE_MODELO_IMAGEN = 'gemini-2.5-flash-image';   // Alternativa: 'gemini-3.1-flash-image-preview'
const ARTE_CARPETA_NOMBRE = 'Arte de Vacantes SLH';
const ARTE_HOJA_REGISTRO = 'Arte_Vacantes';

const ARTE_ESTILOS = {
  foto:        'High-end editorial advertising photograph, natural soft light, shallow depth of field, realistic',
  ilustracion: 'Clean modern flat vector illustration, soft gradients, minimal details, friendly',
  render3d:    'Soft 3D render, smooth clay-like materials, gentle studio lighting, friendly and modern',
  abstracto:   'Abstract corporate background with soft flowing shapes, light rays and subtle medical motifs, no people'
};

/**
 * Devuelve la respuesta si la acción es del generador; null si no lo es
 * (para que tu doPost siga con sus acciones de siempre).
 */
function arte_router_(body) {
  if (!body || typeof body.action !== 'string' || body.action.indexOf('arte_') !== 0) return null;
  try {
    arte_validarClave_(body.clave);
    switch (body.action) {
      case 'arte_estado':   return { ok: true, ia: !!arte_prop_('GEMINI_API_KEY') };
      case 'arte_fondo_ia': return Object.assign({ ok: true }, arte_generarFondo_(body));
      case 'arte_guardar':  return Object.assign({ ok: true }, arte_guardar_(body));
      default:              return { ok: false, error: 'Acción no reconocida: ' + body.action };
    }
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function arte_prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

function arte_validarClave_(clave) {
  const real = arte_prop_('ARTE_CLAVE');
  if (!real) throw new Error('Falta configurar ARTE_CLAVE en las propiedades del script del ATS.');
  if (String(clave || '') !== real) {
    Utilities.sleep(800);   // frena intentos repetidos
    throw new Error('Clave de acceso incorrecta.');
  }
}

/* ---------------- IA ---------------- */

function arte_prompt_(p) {
  const zona = p.formato === 'horizontal'
    ? 'Place the main subject on the right side of the frame; keep the left half calm, darker and uncluttered so text can be overlaid.'
    : 'Place the main subject in the upper half of the frame; keep the lower half calm, darker and uncluttered so text can be overlaid.';
  return [
    'Recruitment advertising visual for a modern private hospital in Mexico.',
    'Scene (described in Spanish): ' + p.escena + '.',
    'Style: ' + (ARTE_ESTILOS[p.estilo] || ARTE_ESTILOS.foto) + '.',
    'Color palette dominated by navy blue and sky blue with clean whites; modern, trustworthy, warm and professional mood.',
    zona,
    'Any people must be adults, natural-looking, wearing generic clinical or work uniforms without logos.',
    'STRICT RULE: absolutely no text, letters, numbers, logos, watermarks or readable signs anywhere in the image.'
  ].join(' ');
}

function arte_generarFondo_(p) {
  const key = arte_prop_('GEMINI_API_KEY');
  if (!key) throw new Error('Falta GEMINI_API_KEY en las propiedades del script del ATS.');

  p.escena = String(p.escena || '').trim().slice(0, 600) || 'fachada de un hospital moderno con cielo azul';
  const ratio = { post: '1:1', historia: '9:16', horizontal: '16:9' }[p.formato] || '1:1';

  const resp = UrlFetchApp.fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(ARTE_MODELO_IMAGEN) + ':generateContent',
    {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': key },
      payload: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: arte_prompt_(p) }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: ratio } }
      }),
      muteHttpExceptions: true
    }
  );

  const codigo = resp.getResponseCode();
  const texto = resp.getContentText();
  if (codigo !== 200) {
    let msg = texto;
    try { msg = JSON.parse(texto).error.message; } catch (e) {}
    if (codigo === 429) throw new Error('Se alcanzó el límite de uso de Gemini. Espera unos minutos o revisa la cuota. (' + msg + ')');
    throw new Error('Gemini respondió ' + codigo + ': ' + msg);
  }

  const json = JSON.parse(texto);
  const cand = (json.candidates || [])[0] || {};
  const partes = (cand.content && cand.content.parts) || [];
  const img = partes.filter(function (x) { return x.inlineData && x.inlineData.data; })[0];
  if (!img) {
    const motivo = cand.finishReason || (json.promptFeedback && json.promptFeedback.blockReason) || 'sin imagen';
    throw new Error('Gemini no devolvió imagen (' + motivo + '). Ajusta la escena e intenta de nuevo.');
  }

  arte_registrar_({ accion: 'Fondo IA', vacanteId: p.vacanteId, puesto: p.puesto, formato: p.formato,
    detalle: (p.estilo || '') + ' | ' + p.escena });

  return { dataUrl: 'data:' + (img.inlineData.mimeType || 'image/png') + ';base64,' + img.inlineData.data };
}

/* ---------------- Drive ---------------- */

function arte_guardar_(p) {
  const m = String(p.dataUrl || '').match(/^data:(image\/(?:png|jpeg));base64,(.+)$/);
  if (!m) throw new Error('La imagen recibida no es válida.');

  const ext = m[1] === 'image/jpeg' ? 'jpg' : 'png';
  const fecha = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd_HHmm');
  const nombre = [fecha, arte_slug_(p.puesto), arte_slug_(p.formato), arte_slug_(p.canal)].join('_') + '.' + ext;

  const archivo = arte_carpeta_().createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], nombre));

  arte_registrar_({ accion: 'Arte guardado', vacanteId: p.vacanteId, puesto: p.puesto, formato: p.formato,
    canal: p.canal, enlace: p.enlace, archivo: archivo.getUrl(), detalle: p.escena });

  return { url: archivo.getUrl(), nombre: nombre };
}

function arte_carpeta_() {
  const id = arte_prop_('ARTE_CARPETA_ID');
  if (id) return DriveApp.getFolderById(id);
  const it = DriveApp.getFoldersByName(ARTE_CARPETA_NOMBRE);
  return it.hasNext() ? it.next() : DriveApp.createFolder(ARTE_CARPETA_NOMBRE);
}

function arte_slug_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
}

/* ---------------- Registro ---------------- */

function arte_registrar_(r) {
  try {
    const id = arte_prop_('ARTE_LIBRO_ID');
    const libro = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
    if (!libro) return;
    let hoja = libro.getSheetByName(ARTE_HOJA_REGISTRO);
    if (!hoja) {
      hoja = libro.insertSheet(ARTE_HOJA_REGISTRO);
      hoja.appendRow(['Fecha', 'Acción', 'ID vacante', 'Puesto', 'Formato', 'Canal', 'Enlace', 'Archivo', 'Detalle']);
      hoja.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#002B49').setFontColor('#FFFFFF');
      hoja.setFrozenRows(1);
    }
    hoja.appendRow([new Date(), r.accion, r.vacanteId || '', r.puesto || '', r.formato || '', r.canal || '',
      r.enlace || '', r.archivo || '', String(r.detalle || '').slice(0, 500)]);
  } catch (e) {
    console.warn('Arte: no se pudo registrar → ' + e.message);
  }
}
