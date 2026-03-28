/* ══════════════════════════════════════════════════════════════════════════════
   GeoMapper — app.js
   Sections:
     1. State & Constants
     2. Map Initialisation
     3. Storage
     4. Toast
     5. File Parsing  (GPX · GeoJSON · CSV)
     6. Layer Management
     7. Note Management
     8. Add-Note Mode
     9. Status Bar
    10. Export — Image
    11. Export / Import — Data
    12. Utilities
    13. Event Listeners
    14. Bootstrap
   ══════════════════════════════════════════════════════════════════════════════ */

/* ── 1. STATE & CONSTANTS ───────────────────────────────────────────────────── */

const STORAGE_KEY_LAYERS = 'geomapper_layers';
const STORAGE_KEY_NOTES  = 'geomapper_notes';

const LAYER_COLORS = [
  '#7fff6a', '#3de8c8', '#ff6b4a',
  '#f5c842', '#b87fff', '#ff94d0', '#4af5ff'
];

let layers         = [];   // { id, name, color, geojson, featureCount }
let notes          = [];   // { id, lat, lng, title, body, tag, date }
let pendingLatLng  = null;
let editingNoteId  = null;
let addNoteMode    = false;
let colorIdx       = 0;


/* ── 2. MAP INITIALISATION ──────────────────────────────────────────────────── */

const map = L.map('map', {
  zoomControl: true,
  preferCanvas: false
}).setView([20, 0], 2);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© OpenStreetMap',
  maxZoom: 19
}).addTo(map);

const gpsLayerGroup  = L.layerGroup().addTo(map);
const noteLayerGroup = L.layerGroup().addTo(map);

map.on('mousemove', e => {
  document.getElementById('coordsDisplay').textContent =
    `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
});

map.on('click', e => {
  if (!addNoteMode) return;
  pendingLatLng = e.latlng;
  openNoteModal(null, e.latlng);
});


/* ── 3. STORAGE ─────────────────────────────────────────────────────────────── */

function saveToStorage() {
  try {
    localStorage.setItem(STORAGE_KEY_LAYERS, JSON.stringify(layers));
    localStorage.setItem(STORAGE_KEY_NOTES,  JSON.stringify(notes));
  } catch (e) {
    toast('Storage full — some data may not be saved', true);
  }
}

function loadFromStorage() {
  try {
    const rawLayers = localStorage.getItem(STORAGE_KEY_LAYERS);
    const rawNotes  = localStorage.getItem(STORAGE_KEY_NOTES);
    if (rawLayers) layers = JSON.parse(rawLayers);
    if (rawNotes)  notes  = JSON.parse(rawNotes);
  } catch (e) {
    layers = [];
    notes  = [];
  }
}


/* ── 4. TOAST ───────────────────────────────────────────────────────────────── */

function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => { el.className = 'toast'; }, 3000);
}


/* ── 5. FILE PARSING ────────────────────────────────────────────────────────── */

function parseFile(file) {
  const reader = new FileReader();
  reader.onload = e => {
    const text = e.target.result;
    const ext  = file.name.split('.').pop().toLowerCase();
    let geojson = null;

    try {
      if (ext === 'gpx')           geojson = gpxToGeoJSON(text);
      else if (ext === 'csv')      geojson = csvToGeoJSON(text);
      else                         geojson = JSON.parse(text);
    } catch (err) {
      toast(`Failed to parse "${file.name}": ${err.message}`, true);
      return;
    }

    if (!geojson || !geojson.features) {
      toast('No features found in file', true);
      return;
    }

    const layerName = file.name.replace(/\.[^/.]+$/, '');
    addLayer(layerName, geojson);
  };
  reader.readAsText(file);
}

function gpxToGeoJSON(gpxText) {
  const parser = new DOMParser();
  const doc    = parser.parseFromString(gpxText, 'text/xml');
  const features = [];

  /* Track points → LineString + individual Points */
  const trkpts = doc.querySelectorAll('trkpt');
  if (trkpts.length > 0) {
    const coords = Array.from(trkpts).map(pt => [
      parseFloat(pt.getAttribute('lon')),
      parseFloat(pt.getAttribute('lat'))
    ]);
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: { type: 'track' }
    });
    trkpts.forEach((pt, i) => {
      const ele = pt.querySelector('ele');
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [parseFloat(pt.getAttribute('lon')), parseFloat(pt.getAttribute('lat'))]
        },
        properties: { index: i, ele: ele ? parseFloat(ele.textContent) : null }
      });
    });
  }

  /* Waypoints */
  doc.querySelectorAll('wpt').forEach(wpt => {
    const name = wpt.querySelector('name');
    const desc = wpt.querySelector('desc');
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [parseFloat(wpt.getAttribute('lon')), parseFloat(wpt.getAttribute('lat'))]
      },
      properties: {
        name: name?.textContent ?? null,
        desc: desc?.textContent ?? null
      }
    });
  });

  /* Routes */
  const rtepts = doc.querySelectorAll('rtept');
  if (rtepts.length > 0) {
    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: Array.from(rtepts).map(pt => [
          parseFloat(pt.getAttribute('lon')),
          parseFloat(pt.getAttribute('lat'))
        ])
      },
      properties: { type: 'route' }
    });
  }

  return { type: 'FeatureCollection', features };
}

function csvToGeoJSON(csvText) {
  const lines   = csvText.trim().split('\n');
  if (lines.length < 2) throw new Error('CSV has no data rows');

  const headers = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/['"]/g, ''));
  const latKey  = headers.find(h => ['lat', 'latitude', 'y'].includes(h));
  const lngKey  = headers.find(h => ['lon', 'lng', 'longitude', 'x'].includes(h));

  if (!latKey || !lngKey) {
    throw new Error('CSV must contain lat/lon (or latitude/longitude) columns');
  }

  const latIdx = headers.indexOf(latKey);
  const lngIdx = headers.indexOf(lngKey);

  const features = lines.slice(1).reduce((acc, line) => {
    const vals = line.split(',').map(v => v.trim().replace(/['"]/g, ''));
    const lat  = parseFloat(vals[latIdx]);
    const lng  = parseFloat(vals[lngIdx]);
    if (isNaN(lat) || isNaN(lng)) return acc;

    const props = {};
    headers.forEach((h, i) => {
      if (i !== latIdx && i !== lngIdx) props[h] = vals[i];
    });

    acc.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties: props
    });
    return acc;
  }, []);

  return { type: 'FeatureCollection', features };
}


/* ── 6. LAYER MANAGEMENT ────────────────────────────────────────────────────── */

function addLayer(name, geojson) {
  const color = LAYER_COLORS[colorIdx % LAYER_COLORS.length];
  colorIdx++;

  layers.push({
    id:           Date.now().toString(),
    name,
    color,
    geojson,
    featureCount: geojson.features.length
  });

  saveToStorage();
  renderAllLayers();
  renderLayersList();
  updateStatus();
  toast(`Loaded "${name}" — ${geojson.features.length} features`);
}

function removeLayer(id) {
  layers = layers.filter(l => l.id !== id);
  saveToStorage();
  renderAllLayers();
  renderLayersList();
  updateStatus();
}

function renderAllLayers() {
  gpsLayerGroup.clearLayers();

  layers.forEach(layer => {
    const { color, geojson } = layer;

    L.geoJSON(geojson, {
      style: {
        color,
        weight:      2.5,
        opacity:     0.9,
        fillColor:   color,
        fillOpacity: 0.3
      },
      pointToLayer: (_feature, latlng) =>
        L.circleMarker(latlng, {
          radius:      5,
          fillColor:   color,
          color:       '#fff',
          weight:      1.5,
          opacity:     1,
          fillOpacity: 0.9
        }),
      onEachFeature: (feature, leafletLayer) => {
        const props = feature.properties;
        if (!props || Object.keys(props).length === 0) return;

        const lines = Object.entries(props)
          .filter(([, v]) => v != null && v !== '')
          .map(([k, v]) => `<span style="color:var(--text-dim)">${k}:</span> ${v}`)
          .join('<br>');

        if (lines) {
          leafletLayer.bindPopup(
            `<div style="font-size:11px;line-height:1.6">${lines}</div>`
          );
        }
      }
    }).addTo(gpsLayerGroup);
  });

  /* Fit map to all loaded layers */
  if (layers.length > 0) {
    try {
      const combined = L.geoJSON(layers.map(l => l.geojson));
      if (combined.getBounds().isValid()) {
        map.fitBounds(combined.getBounds(), { padding: [40, 40] });
      }
    } catch (e) { /* ignore invalid bounds */ }
  }
}

function renderLayersList() {
  const el = document.getElementById('layersList');

  if (layers.length === 0) {
    el.innerHTML = '<div class="empty-state">No layers loaded yet.<br>Drop a GPS file to begin.</div>';
    return;
  }

  el.innerHTML = layers.map(l => `
    <div class="layer-item">
      <div class="layer-dot" style="background:${l.color}"></div>
      <span class="layer-name" title="${escHtml(l.name)}">${escHtml(l.name)}</span>
      <span class="layer-count">${l.featureCount}</span>
      <button class="layer-delete" onclick="removeLayer('${l.id}')" title="Remove layer">✕</button>
    </div>
  `).join('');
}


/* ── 7. NOTE MANAGEMENT ─────────────────────────────────────────────────────── */

function openNoteModal(existingNote = null, latlng = null) {
  editingNoteId = existingNote ? existingNote.id : null;

  const lat = existingNote ? existingNote.lat : latlng.lat;
  const lng = existingNote ? existingNote.lng : latlng.lng;

  document.getElementById('modalTitle').textContent  = existingNote ? 'Edit Note' : 'New Geo Note';
  document.getElementById('modalCoords').textContent = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  document.getElementById('noteTitle').value         = existingNote?.title ?? '';
  document.getElementById('noteBody').value          = existingNote?.body  ?? '';
  document.getElementById('noteTag').value           = existingNote?.tag   ?? '';

  document.getElementById('noteModal').classList.add('open');
  setTimeout(() => document.getElementById('noteTitle').focus(), 50);
}

function closeNoteModal() {
  document.getElementById('noteModal').classList.remove('open');
  if (addNoteMode) toggleAddNoteMode(false);
  pendingLatLng = null;
  editingNoteId = null;
}

function saveNote() {
  const title = document.getElementById('noteTitle').value.trim() || 'Untitled Note';
  const body  = document.getElementById('noteBody').value.trim();
  const tag   = document.getElementById('noteTag').value.trim();

  if (editingNoteId) {
    const note = notes.find(n => n.id === editingNoteId);
    if (note) {
      note.title = title;
      note.body  = body;
      note.tag   = tag;
    }
  } else {
    if (!pendingLatLng) return;
    notes.push({
      id:   Date.now().toString(),
      lat:  pendingLatLng.lat,
      lng:  pendingLatLng.lng,
      title,
      body,
      tag,
      date: new Date().toISOString()
    });
  }

  saveToStorage();
  renderNotes();
  renderNotesList();
  updateStatus();
  closeNoteModal();
  toast(editingNoteId ? 'Note updated' : 'Note saved');
}

function deleteNote(id) {
  notes = notes.filter(n => n.id !== id);
  saveToStorage();
  renderNotes();
  renderNotesList();
  updateStatus();
  map.closePopup();
  toast('Note deleted');
}

function editNote(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  map.closePopup();
  openNoteModal(note);
}

function flyToNote(id) {
  const note = notes.find(n => n.id === id);
  if (!note) return;
  map.flyTo([note.lat, note.lng], Math.max(map.getZoom(), 13), { duration: 0.8 });
}

function renderNotes() {
  noteLayerGroup.clearLayers();

  notes.forEach(note => {
    const icon = L.divIcon({
      className: '',
      html: `<div style="
        width:18px; height:18px;
        background:#3de8c8;
        border:2px solid rgba(255,255,255,0.4);
        border-radius:50% 50% 50% 0;
        transform:rotate(-45deg);
        box-shadow:0 0 10px #3de8c8;
      "></div>`,
      iconSize:   [18, 18],
      iconAnchor: [9, 18]
    });

    const marker = L.marker([note.lat, note.lng], { icon });
    marker.bindPopup(buildNotePopup(note), { minWidth: 180 });
    marker.addTo(noteLayerGroup);
  });
}

function buildNotePopup(note) {
  return `
    <div class="popup-title">${escHtml(note.title)}</div>
    ${note.tag  ? `<div class="popup-tag"># ${escHtml(note.tag)}</div>` : ''}
    ${note.body ? `<div class="popup-body">${escHtml(note.body)}</div>` : ''}
    <div class="popup-date">${new Date(note.date).toLocaleString()}</div>
    <div class="popup-actions">
      <button class="popup-btn"     onclick="editNote('${note.id}')">Edit</button>
      <button class="popup-btn del" onclick="deleteNote('${note.id}')">Delete</button>
    </div>
  `;
}

function renderNotesList() {
  const el = document.getElementById('notesList');
  document.getElementById('noteCount').textContent =
    `${notes.length} note${notes.length !== 1 ? 's' : ''}`;

  if (notes.length === 0) {
    el.innerHTML = '<div class="empty-state">No notes yet.<br>Click "Add Note" then tap the map.</div>';
    return;
  }

  el.innerHTML = [...notes].reverse().map(n => `
    <div class="note-card" onclick="flyToNote('${n.id}')">
      <div class="note-title">${escHtml(n.title)}</div>
      <div class="note-coords">
        ${n.lat.toFixed(5)}, ${n.lng.toFixed(5)}
        ${n.tag ? ` · #${escHtml(n.tag)}` : ''}
      </div>
      ${n.body ? `<div class="note-body">${escHtml(n.body)}</div>` : ''}
      <div class="note-date">${new Date(n.date).toLocaleString()}</div>
    </div>
  `).join('');
}


/* ── 8. ADD-NOTE MODE ───────────────────────────────────────────────────────── */

function toggleAddNoteMode(force) {
  addNoteMode = force !== undefined ? force : !addNoteMode;

  const btn = document.getElementById('btnAddNote');
  const ind = document.getElementById('modeIndicator');

  if (addNoteMode) {
    btn.style.borderColor = 'var(--accent)';
    btn.style.color       = 'var(--accent)';
    ind.style.display     = 'flex';
    document.body.classList.add('add-note-mode');
  } else {
    btn.style.borderColor = '';
    btn.style.color       = '';
    ind.style.display     = 'none';
    document.body.classList.remove('add-note-mode');
  }
}


/* ── 9. STATUS BAR ──────────────────────────────────────────────────────────── */

function updateStatus() {
  const totalFeatures = layers.reduce((sum, l) => sum + l.featureCount, 0);
  const layerWord     = layers.length !== 1 ? 'layers' : 'layer';
  const noteWord      = notes.length  !== 1 ? 'notes'  : 'note';
  document.getElementById('layerInfo').textContent =
    `${layers.length} ${layerWord} · ${totalFeatures} features · ${notes.length} ${noteWord}`;
}


/* ── 10. EXPORT — IMAGE ─────────────────────────────────────────────────────── */

async function exportMapImage() {
  toast('Generating image…');
  if (!window.html2canvas) {
    await loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js');
  }
  const canvas = await html2canvas(document.getElementById('map'), {
    useCORS:         true,
    allowTaint:      true,
    backgroundColor: '#0d0f0e'
  });
  triggerDownload(canvas.toDataURL('image/png'), `geomapper-${Date.now()}.png`);
  toast('Map exported as PNG');
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script  = document.createElement('script');
    script.src    = src;
    script.onload  = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}


/* ── 11. EXPORT / IMPORT — DATA ─────────────────────────────────────────────── */

function exportData() {
  const payload = {
    version:  1,
    exported: new Date().toISOString(),
    layers:   layers.map(({ id, name, color, featureCount, geojson }) =>
                ({ id, name, color, featureCount, geojson })),
    notes
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  triggerDownload(URL.createObjectURL(blob), `geomapper-export-${Date.now()}.json`);
  toast(`Exported ${layers.length} layers + ${notes.length} notes`);
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);
      if (!data.version || !Array.isArray(data.layers) || !Array.isArray(data.notes)) {
        throw new Error('Unrecognised file format');
      }
      layers   = data.layers;
      notes    = data.notes;
      colorIdx = layers.length;

      saveToStorage();
      renderAllLayers();
      renderLayersList();
      renderNotes();
      renderNotesList();
      updateStatus();
      toast(`Imported ${layers.length} layers + ${notes.length} notes`);
    } catch (err) {
      toast('Failed to import: ' + err.message, true);
    }
  };
  reader.readAsText(file);
}


/* ── 12. UTILITIES ──────────────────────────────────────────────────────────── */

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function triggerDownload(href, filename) {
  const link      = document.createElement('a');
  link.href       = href;
  link.download   = filename;
  link.click();
}

function switchToTab(name) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.querySelector(`.tab-btn[data-tab="${name}"]`).classList.add('active');
  document.getElementById(`tab-${name}`).classList.add('active');
}


/* ── 13. EVENT LISTENERS ────────────────────────────────────────────────────── */

/* Sidebar tabs */
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchToTab(btn.dataset.tab));
});

/* File input (browse button) */
document.getElementById('fileInput').addEventListener('change', e => {
  Array.from(e.target.files).forEach(parseFile);
  e.target.value = '';
});

/* Dropzone drag-and-drop */
const dropzone = document.getElementById('dropzone');
dropzone.addEventListener('dragover',  e => { e.preventDefault(); dropzone.classList.add('drag-over'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
dropzone.addEventListener('drop', e => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  Array.from(e.dataTransfer.files).forEach(parseFile);
});

/* Add Note button */
document.getElementById('btnAddNote').addEventListener('click', () => {
  toggleAddNoteMode();
  if (addNoteMode) switchToTab('notes');
});

/* Modal — save / cancel / backdrop / keyboard */
document.getElementById('saveNote').addEventListener('click', saveNote);
document.getElementById('cancelNote').addEventListener('click', closeNoteModal);

document.getElementById('noteModal').addEventListener('click', e => {
  if (e.target === document.getElementById('noteModal')) closeNoteModal();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeNoteModal();
  if (e.key === 'Enter' && e.ctrlKey &&
      document.getElementById('noteModal').classList.contains('open')) saveNote();
});

/* Header action buttons */
document.getElementById('btnExportImg').addEventListener('click', exportMapImage);
document.getElementById('btnExportData').addEventListener('click', exportData);

document.getElementById('importDataInput').addEventListener('change', e => {
  if (e.target.files[0]) {
    importData(e.target.files[0]);
    e.target.value = '';
  }
});

document.getElementById('btnClearAll').addEventListener('click', () => {
  if (!confirm('Clear all layers and notes? This cannot be undone.')) return;
  layers = [];
  notes  = [];
  saveToStorage();
  renderAllLayers();
  renderLayersList();
  renderNotes();
  renderNotesList();
  updateStatus();
  toast('All data cleared');
});

/* Expose functions needed by Leaflet popup inline handlers */
window.editNote   = editNote;
window.deleteNote = deleteNote;
window.flyToNote  = flyToNote;
window.removeLayer = removeLayer;


/* ── 14. BOOTSTRAP ──────────────────────────────────────────────────────────── */

loadFromStorage();
renderAllLayers();
renderLayersList();
renderNotes();
renderNotesList();
updateStatus();
