'use strict';

const $ = id => document.getElementById(id);
const video = $('video');
const canvas = $('canvas');
const view = $('view');
const frame = $('frame');
const review = $('review');
const zoom = $('zoom');
const photoHelp = '写真を選び、写真ライブラリへを押します。';
const temporaryHelp = 'この写真は一時保持のみです。アプリを閉じる前に写真ライブラリへ保存してください。';
let stream;
let facing = 'environment';
let cameraGeneration = 0;
let resumeCamera = false;
let starting = false;
let capturing = false;
let zooming = false;
let hardwareZoom;
let digitalZoom = 1;
let photos = [];
let selected = 0;
let photoURL;
let thumbURL;
let photoBusy = false;
const chosen = new Set();

function message(text) {
  $('status').textContent = text;
}

function updateControls() {
  const ready = Boolean(stream && !starting && !frame.hidden);
  $('start').disabled = starting;
  $('flip').disabled = !ready;
  zoom.disabled = !ready || capturing;
  $('snap').disabled = !ready || capturing || zooming || photoBusy;
}

function stopCamera() {
  cameraGeneration++;
  starting = false;
  zooming = false;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  frame.hidden = true;
  $('start').hidden = false;
  $('dimensions').textContent = '';
  updateControls();
}

function cropSize() {
  return {
    width: Math.max(1, Math.floor(video.videoWidth / digitalZoom)),
    height: Math.max(1, Math.floor(video.videoHeight / digitalZoom))
  };
}

function layoutFrame() {
  if (!stream || !video.videoWidth || !video.videoHeight) return;
  const { width, height } = cropSize();
  const fit = Math.min(view.clientWidth / width, view.clientHeight / height);
  frame.style.width = (width * fit) + 'px';
  frame.style.height = (height * fit) + 'px';
  video.style.width = (video.videoWidth / width * 100) + '%';
  video.style.height = (video.videoHeight / height * 100) + '%';
  video.style.position = 'absolute';
  video.style.left = '50%';
  video.style.top = '50%';
  video.style.transform = 'translate(-50%, -50%)';
  $('dimensions').textContent = width + ' × ' + height;
}

function configureZoom(track, capabilities) {
  const range = capabilities.zoom;
  hardwareZoom = Number.isFinite(range?.min) && range.max > range.min ? range : undefined;
  digitalZoom = 1;
  zoom.min = hardwareZoom?.min ?? 1;
  zoom.max = hardwareZoom?.max ?? 4;
  zoom.step = hardwareZoom?.step > 0 ? hardwareZoom.step : 'any';
  zoom.value = hardwareZoom ? track.getSettings().zoom ?? hardwareZoom.min : 1;
  zoom.setAttribute('aria-label', hardwareZoom ? 'カメラズーム' : 'デジタルズーム');
  $('zoomLabel').textContent = Number(zoom.value).toFixed(1) + '×';
  layoutFrame();
}

async function startCamera() {
  if (starting || document.hidden) return;
  stopCamera();
  const generation = cameraGeneration;
  starting = true;
  updateControls();
  message('カメラを準備しています…');
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('カメラを使うにはHTTPSで開いてください。');
    }
    const requested = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 3840 }, height: { ideal: 2880 } }
    });
    if (generation !== cameraGeneration) {
      requested.getTracks().forEach(track => track.stop());
      return;
    }
    stream = requested;
    const track = stream.getVideoTracks()[0];
    track.addEventListener('ended', () => {
      if (generation !== cameraGeneration) return;
      stopCamera();
      message('カメラが停止しました。もう一度起動してください。');
    });
    const capabilities = track.getCapabilities?.() ?? {};
    if (capabilities.focusMode?.includes('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    video.srcObject = stream;
    await video.play();
    if (generation !== cameraGeneration) return;
    configureZoom(track, capabilities);
    frame.hidden = false;
    $('start').hidden = true;
    message('');
  } catch (error) {
    if (generation !== cameraGeneration) return;
    stopCamera();
    const reasons = {
      NotAllowedError: 'カメラの許可が必要です。Safariのカメラ設定を確認して、もう一度起動してください。',
      NotFoundError: '利用できるカメラが見つかりません。',
      NotReadableError: 'カメラを使用できません。他のアプリを閉じてお試しください。'
    };
    message(reasons[error.name] ?? error.message ?? 'カメラを起動できませんでした。');
  } finally {
    if (generation === cameraGeneration) {
      starting = false;
      updateControls();
    }
  }
}

async function updateZoom() {
  const track = stream?.getVideoTracks()[0];
  if (!track) return;
  if (!hardwareZoom) {
    digitalZoom = Number(zoom.value);
    $('zoomLabel').textContent = digitalZoom.toFixed(1) + '×';
    layoutFrame();
    return;
  }
  if (zooming) return;
  const generation = cameraGeneration;
  zooming = true;
  updateControls();
  try {
    let requested;
    do {
      requested = Number(zoom.value);
      await track.applyConstraints({ advanced: [{ zoom: requested }] });
      if (generation !== cameraGeneration) return;
      const actual = track.getSettings().zoom;
      if (!Number.isFinite(actual) || Math.abs(actual - requested) > Math.max(hardwareZoom.step || 0, 0.05)) {
        throw new Error('Camera zoom unavailable');
      }
      $('zoomLabel').textContent = actual.toFixed(1) + '×';
    } while (requested !== Number(zoom.value));
  } catch {
    if (generation !== cameraGeneration) return;
    configureZoom(track, {});
    message('デジタルズームに切り替えました。');
  } finally {
    if (generation === cameraGeneration) {
      zooming = false;
      updateControls();
    }
  }
}

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('board-camera-photos:' + new URL('./', location.href).pathname, 1);
  request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'id' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function photoStore(mode, operation) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('photos', mode);
    const request = operation(transaction.objectStore('photos'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? new Error('写真の処理が中断されました。'));
  });
}

function updateThumbnail() {
  if (thumbURL) URL.revokeObjectURL(thumbURL);
  const latest = photos.at(-1);
  thumbURL = latest ? URL.createObjectURL(latest.blob) : undefined;
  $('last').disabled = !latest;
  $('thumb').hidden = !latest;
  $('lastText').hidden = Boolean(latest);
  if (thumbURL) $('thumb').src = thumbURL;
  else $('thumb').removeAttribute('src');
}

function showPhoto(fromCapture = false) {
  const photo = photos[selected];
  if (!photo) return;
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = URL.createObjectURL(photo.blob);
  $('photo').src = photoURL;
  $('position').textContent = (selected + 1) + ' / ' + photos.length;
  $('older').disabled = selected === 0;
  $('newer').disabled = selected >= photos.length - 1;
  updateSelection();
  review.classList.toggle('capture-review', fromCapture);
  $('captureActions').hidden = !fromCapture;
  document.querySelectorAll('.gallery-action').forEach(row => { row.hidden = fromCapture; });
  $('reviewInfo').textContent = photo.temporary ? temporaryHelp : fromCapture ? '' : photoHelp;
  if (!review.open) {
    review.showModal();
    $(fromCapture ? 'retake' : 'close').focus();
  }
}

const initialPhotos = photoStore('readonly', store => store.getAll()).then(saved => {
  photos = saved;
  updateThumbnail();
}).catch(() => message('端末内の写真保管庫を開けません。撮影した写真は一時保持されます。'));

async function capture() {
  if (capturing || zooming || video.readyState < 2 || !video.videoWidth) return;
  capturing = true;
  updateControls();
  try {
    const { width, height } = cropSize();
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { alpha: false }).drawImage(video,
      (video.videoWidth - width) / 2, (video.videoHeight - height) / 2, width, height,
      0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.96));
    if (!blob || blob.type !== 'image/jpeg') throw new Error('JPEGを作成できませんでした。');
    await initialPhotos;
    const id = new Date().toISOString() + '-' + crypto.randomUUID();
    const photo = { id, name: 'board-' + id.replace(/[:.]/g, '-') + '.jpg', blob };
    try {
      await photoStore('readwrite', store => store.add(photo));
    } catch {
      photo.temporary = true;
    }
    photos.push(photo);
    updateThumbnail();
    selected = photos.length - 1;
    showPhoto(true);
    message(photo.temporary ? temporaryHelp : '端末内に保存しました');
  } catch (error) {
    message(error.message ?? '撮影できませんでした。');
  } finally {
    canvas.width = canvas.height = 1;
    capturing = false;
    updateControls();
  }
}

$('start').onclick = startCamera;
$('flip').onclick = () => {
  const activeFacing = stream.getVideoTracks()[0].getSettings().facingMode ?? facing;
  facing = activeFacing === 'environment' ? 'user' : 'environment';
  startCamera();
};
$('toggleGrid').onclick = event => {
  $('grid').hidden = !$('grid').hidden;
  event.currentTarget.setAttribute('aria-pressed', String(!$('grid').hidden));
};
zoom.oninput = updateZoom;
$('snap').onclick = capture;
$('last').onclick = () => {
  chosen.clear();
  selected = photos.length - 1;
  showPhoto();
};
$('close').onclick = () => review.close();
$('retake').onclick = () => {
  review.close();
  $('snap').focus();
};
review.addEventListener('cancel', event => {
  if (photoBusy) event.preventDefault();
});
review.addEventListener('close', () => {
  if (review.open) return;
  $('photo').removeAttribute('src');
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = undefined;
});
$('older').onclick = () => { if (!photoBusy) { selected--; showPhoto(); } };
$('newer').onclick = () => { if (!photoBusy) { selected++; showPhoto(); } };
function updateSelection() {
  const current = photos[selected];
  $('pick').setAttribute('aria-pressed', String(Boolean(current && chosen.has(current.id))));
  $('selectionCount').textContent = chosen.size + '枚選択';
  $('share').disabled = chosen.size === 0 || photoBusy;
  $('pick').disabled = photoBusy || !current;
  $('delete').disabled = photoBusy;
  for (const id of ['copyPhoto', 'savePhoto', 'sharePhoto', 'retake']) {
    $(id).disabled = photoBusy;
  }
}

$('pick').onclick = () => {
  const { id } = photos[selected];
  if (chosen.has(id)) chosen.delete(id);
  else chosen.add(id);
  updateSelection();
};

async function sharePhotos(selection, forLibrary) {
  if (!selection.length || photoBusy) return;
  const files = selection
    .map(photo => new File([photo.blob], photo.name, { type: 'image/jpeg' }));
  try {
    if (!navigator.canShare?.({ files })) {
      $('reviewInfo').textContent = files.length > 1
        ? 'この端末ではこの組み合わせを渡せません。選択枚数を減らしてください。'
        : 'この端末はファイル共有に対応していません。写真はアプリ内で確認できます。';
      return;
    }
    photoBusy = true;
    updateSelection();
    if (forLibrary) $('reviewInfo').textContent = '共有メニューで「画像を保存」を選んでください。';
    await navigator.share({ files });
    $('reviewInfo').textContent = forLibrary ? '保存先は写真アプリで確認してください。' : '';
  } catch (error) {
    if (error.name !== 'AbortError') {
      $('reviewInfo').textContent = files.length > 1
        ? '共有メニューを開けませんでした。選択枚数を減らしてお試しください。'
        : '共有メニューを開けませんでした。もう一度お試しください。';
    } else {
      $('reviewInfo').textContent = '';
    }
  } finally {
    photoBusy = false;
    updateSelection();
  }
}

$('share').onclick = () => sharePhotos(photos.filter(photo => chosen.has(photo.id)), true);
$('savePhoto').onclick = () => sharePhotos([photos[selected]], true);
$('sharePhoto').onclick = () => sharePhotos([photos[selected]], false);

async function previewPNG() {
  const image = $('photo');
  await image.decode();
  const png = document.createElement('canvas');
  png.width = image.naturalWidth;
  png.height = image.naturalHeight;
  try {
    png.getContext('2d').drawImage(image, 0, 0);
    const blob = await new Promise(resolve => png.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG conversion failed');
    return blob;
  } finally {
    png.width = png.height = 1;
  }
}

$('copyPhoto').onclick = async () => {
  if (photoBusy) return;
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    $('reviewInfo').textContent = 'このブラウザは画像コピーに対応していません。「保存」または「共有」をお使いください。';
    return;
  }
  photoBusy = true;
  updateSelection();
  try {
    // Safari requires write() during the button gesture, before awaiting PNG conversion.
    const png = previewPNG();
    png.catch(() => {});
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    $('reviewInfo').textContent = '画像をコピーしました。';
  } catch {
    $('reviewInfo').textContent = '画像をコピーできませんでした。「保存」または「共有」をお使いください。';
  } finally {
    photoBusy = false;
    updateSelection();
  }
};

$('delete').onclick = async () => {
  const photo = photos[selected];
  if (!photo || photoBusy || !confirm('この写真をアプリ内から削除しますか？')) return;
  photoBusy = true;
  last.disabled = true;
  updateSelection();
  updateControls();
  try {
    if (!photo.temporary) await photoStore('readwrite', store => store.delete(photo.id));
    chosen.delete(photo.id);
    photos.splice(photos.indexOf(photo), 1);
    selected = Math.min(selected, photos.length - 1);
    if (!photos.length) review.close();
    else if (review.open) showPhoto();
    message('写真をアプリ内から削除しました。');
  } catch {
    $('reviewInfo').textContent = '削除できませんでした。もう一度お試しください。';
  } finally {
    photoBusy = false;
    updateThumbnail();
    updateSelection();
    updateControls();
  }
};

function cancelGesture(event) {
  if (event.cancelable) event.preventDefault();
}

for (const type of ['gesturestart', 'gesturechange', 'dblclick', 'contextmenu']) {
  document.addEventListener(type, cancelGesture, { passive: false });
}
document.addEventListener('touchmove', event => {
  // Preserve the native range input's one-finger drag.
  if (event.touches.length !== 1 || event.target !== zoom) cancelGesture(event);
}, { passive: false });

new ResizeObserver(layoutFrame).observe(view);
video.addEventListener('resize', layoutFrame);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    resumeCamera = resumeCamera || Boolean(stream || starting);
    stopCamera();
  } else if (resumeCamera) {
    resumeCamera = false;
    startCamera();
  }
});
window.addEventListener('pagehide', () => {
  resumeCamera = resumeCamera || Boolean(stream || starting);
  stopCamera();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && resumeCamera && !document.hidden) {
    resumeCamera = false;
    startCamera();
  }
});

if (document.hidden) resumeCamera = true;
else startCamera();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(async registration => {
    const observeUpdate = () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && registration.waiting) {
          $('offline').textContent = '更新あり・すべての画面を閉じて開き直してください';
        }
      });
    };
    registration.addEventListener('updatefound', observeUpdate);
    observeUpdate();
    await navigator.serviceWorker.ready;
    $('offline').textContent = registration.waiting
      ? '更新あり・すべての画面を閉じて開き直してください'
      : 'オフライン準備完了';
  }).catch(() => { $('offline').textContent = 'オフライン準備に失敗しました'; });
} else {
  $('offline').textContent = 'オフライン起動に未対応です';
}
