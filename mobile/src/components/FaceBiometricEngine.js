import React, { useRef, useImperativeHandle, forwardRef, useEffect } from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';

// ─────────────────────────────────────────────────────────────────────────────
// FaceBiometricEngine
//
// Runs real deep-learning facial detection + 68-point landmark alignment +
// 128-dimensional ResNet-34 face embedding extraction (@vladmandic/face-api)
// inside a hidden WebView (works in Expo Go & EAS Android APK with zero extra
// native plugins). Model weights are HTTP-cached by Android WebView after first load.
// ─────────────────────────────────────────────────────────────────────────────

const ENGINE_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background:transparent;">
<script>
(function () {
  var MODEL_BASES = [
    'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model',
    'https://unpkg.com/@vladmandic/face-api/model'
  ];
  var SCRIPT_URLS = [
    'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/dist/face-api.js',
    'https://unpkg.com/@vladmandic/face-api/dist/face-api.js'
  ];

  var engineReady = false;
  var engineError = null;
  var initPromise = null;
  var buffers = {};

  function send(obj) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(obj));
      }
    } catch (e) {}
  }

  function loadScript(url) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Failed to load ' + url)); };
      document.head.appendChild(s);
    });
  }

  async function initEngine() {
    if (engineReady) return true;
    if (initPromise) return initPromise;

    initPromise = (async function () {
      try {
        var loadedScript = false;
        for (var i = 0; i < SCRIPT_URLS.length; i++) {
          try {
            await loadScript(SCRIPT_URLS[i]);
            if (window.faceapi) {
              loadedScript = true;
              break;
            }
          } catch (_) {}
        }
        if (!loadedScript || !window.faceapi) {
          throw new Error('Could not load facial recognition library.');
        }

        try {
          if (window.faceapi.tf && window.faceapi.tf.setBackend) {
            try {
              await window.faceapi.tf.setBackend('webgl');
              await window.faceapi.tf.ready();
            } catch (_) {
              await window.faceapi.tf.setBackend('cpu');
              await window.faceapi.tf.ready();
            }
          }
        } catch (_) {}

        var loadedModels = false;
        var lastErr = null;
        for (var m = 0; m < MODEL_BASES.length; m++) {
          try {
            var base = MODEL_BASES[m];
            await Promise.all([
              window.faceapi.nets.tinyFaceDetector.loadFromUri(base),
              window.faceapi.nets.faceLandmark68TinyNet.loadFromUri(base),
              window.faceapi.nets.faceRecognitionNet.loadFromUri(base)
            ]);
            loadedModels = true;
            break;
          } catch (e) {
            lastErr = e;
          }
        }
        if (!loadedModels) {
          throw lastErr || new Error('Could not load facial recognition model weights.');
        }

        engineReady = true;
        engineError = null;
        send({ type: 'ready' });
        return true;
      } catch (err) {
        engineError = (err && err.message) ? err.message : 'Face engine initialization failed';
        initPromise = null;
        send({ type: 'error', message: engineError });
        throw err;
      }
    })();

    return initPromise;
  }

  function decodeDataUrlToCanvas(dataUrl, maxDim) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () {
        var w = img.naturalWidth || img.width || 320;
        var h = img.naturalHeight || img.height || 320;
        var scale = Math.min(1, maxDim / Math.max(w, h));
        var cw = Math.max(64, Math.round(w * scale));
        var ch = Math.max(64, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, cw, ch);
        resolve(canvas);
      };
      img.onerror = function () {
        reject(new Error('Could not decode captured image.'));
      };
      img.src = dataUrl.indexOf('data:') === 0 ? dataUrl : ('data:image/jpeg;base64,' + dataUrl);
    });
  }

  async function extractSingleDescriptor(dataUrl) {
    var canvas = await decodeDataUrlToCanvas(dataUrl, 480);
    var opts1 = new window.faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 });
    var detections = await window.faceapi
      .detectAllFaces(canvas, opts1)
      .withFaceLandmarks(true)
      .withFaceDescriptors();

    if (!detections || detections.length === 0) {
      var opts2 = new window.faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.30 });
      detections = await window.faceapi
        .detectAllFaces(canvas, opts2)
        .withFaceLandmarks(true)
        .withFaceDescriptors();
    }

    if (!detections || detections.length === 0) {
      return { faceDetected: false, faceCount: 0, descriptor: null, detectionScore: 0 };
    }

    // Select the largest prominent face in frame
    detections.sort(function (a, b) {
      var areaA = (a.detection.box.width || 0) * (a.detection.box.height || 0);
      var areaB = (b.detection.box.width || 0) * (b.detection.box.height || 0);
      return areaB - areaA;
    });

    var best = detections[0];
    var descArray = Array.from(best.descriptor).map(function (n) {
      return Number(n.toFixed(6));
    });
    return {
      faceDetected: true,
      faceCount: detections.length,
      descriptor: descArray,
      detectionScore: Number((best.detection.score || 0).toFixed(4))
    };
  }

  window.__faceReset = function (key) {
    buffers[key] = '';
  };
  window.__faceChunk = function (key, chunk) {
    buffers[key] = (buffers[key] || '') + chunk;
  };
  window.__faceAnalyze = async function (taskId, key) {
    try {
      await initEngine();
      var dataUrl = buffers[key] || '';
      delete buffers[key];
      if (!dataUrl || dataUrl.length < 100) {
        send({ type: 'result', taskId: taskId, ok: false, error: 'Empty image payload.' });
        return;
      }
      var res = await extractSingleDescriptor(dataUrl);
      send({ type: 'result', taskId: taskId, ok: true, data: res });
    } catch (err) {
      delete buffers[key];
      send({
        type: 'result',
        taskId: taskId,
        ok: false,
        error: (err && err.message) ? err.message : 'Face analysis error'
      });
    }
  };

  // Start preloading neural network weights immediately when mounted
  initEngine().catch(function () {});
})();
</script>
</body>
</html>`;

const FaceBiometricEngine = forwardRef(function FaceBiometricEngine({ onReadyChange }, ref) {
  const webViewRef = useRef(null);
  const pendingRef = useRef(new Map());
  const readyRef = useRef(false);
  const loadedRef = useRef(false);
  const loadResolversRef = useRef([]);
  const taskCounterRef = useRef(0);

  const waitForWebViewLoad = () => {
    if (loadedRef.current) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, 4000);
      loadResolversRef.current.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  };

  useEffect(() => {
    const pendingMap = pendingRef.current;
    return () => {
      pendingMap.forEach(({ reject, timer }) => {
        clearTimeout(timer);
        reject(new Error('Facial recognition engine unmounted.'));
      });
      pendingMap.clear();
    };
  }, []);

  const handleLoadEnd = () => {
    loadedRef.current = true;
    const resolvers = loadResolversRef.current.splice(0);
    resolvers.forEach((fn) => fn());
  };

  const handleMessage = (event) => {
    try {
      const msg = JSON.parse(event?.nativeEvent?.data || '{}');
      if (msg.type === 'ready') {
        readyRef.current = true;
        if (onReadyChange) onReadyChange({ ready: true, error: null });
      } else if (msg.type === 'error') {
        readyRef.current = false;
        if (onReadyChange) onReadyChange({ ready: false, error: msg.message || 'Model load error' });
      } else if (msg.type === 'result' && msg.taskId) {
        const entry = pendingRef.current.get(msg.taskId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingRef.current.delete(msg.taskId);
          if (msg.ok) {
            entry.resolve(msg.data);
          } else {
            entry.reject(new Error(msg.error || 'Facial recognition failed.'));
          }
        }
      }
    } catch (_) {}
  };

  useImperativeHandle(ref, () => ({
    isReady: () => readyRef.current,
    extractDescriptor: async (imageDataUrl, timeoutMs = 40000) => {
      await waitForWebViewLoad();
      return new Promise((resolve, reject) => {
        if (!webViewRef.current) {
          reject(new Error('Facial recognition engine is not mounted.'));
          return;
        }
        if (!imageDataUrl || typeof imageDataUrl !== 'string') {
          reject(new Error('Missing image data for facial analysis.'));
          return;
        }

        taskCounterRef.current += 1;
        const taskId = `face_task_${Date.now()}_${taskCounterRef.current}`;
        const bufKey = `buf_${taskCounterRef.current}`;

        const timer = setTimeout(() => {
          pendingRef.current.delete(taskId);
          reject(new Error('Facial recognition timed out. Please check your internet connection and retry.'));
        }, timeoutMs);

        pendingRef.current.set(taskId, { resolve, reject, timer });

        // Send base64 image in safe 32KB chunks via injectJavaScript so Android WebView never truncates large payloads
        const CHUNK_SIZE = 32000;
        webViewRef.current.injectJavaScript(`window.__faceReset(${JSON.stringify(bufKey)}); true;`);
        for (let offset = 0; offset < imageDataUrl.length; offset += CHUNK_SIZE) {
          const piece = imageDataUrl.slice(offset, offset + CHUNK_SIZE);
          webViewRef.current.injectJavaScript(`window.__faceChunk(${JSON.stringify(bufKey)}, ${JSON.stringify(piece)}); true;`);
        }
        webViewRef.current.injectJavaScript(`window.__faceAnalyze(${JSON.stringify(taskId)}, ${JSON.stringify(bufKey)}); true;`);
      });
    },
  }));

  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', width: 2, height: 2, opacity: 0.01, overflow: 'hidden', left: -10, top: -10 }}
    >
      <WebView
        ref={webViewRef}
        originWhitelist={['*']}
        source={{ html: ENGINE_HTML, baseUrl: 'https://cdn.jsdelivr.net/' }}
        onLoadEnd={handleLoadEnd}
        onMessage={handleMessage}
        javaScriptEnabled={true}
        domStorageEnabled={true}
        cacheEnabled={true}
        mixedContentMode="always"
        allowUniversalAccessFromFileURLs={true}
        style={{ width: 200, height: 200 }}
      />
    </View>
  );
});

export default FaceBiometricEngine;
