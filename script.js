(function () {
  // ---------- Note frequencies ----------
  const FREQ = {
    C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392.00, A4: 440.00, B4: 493.88,
    C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, G5: 783.99, A5: 880.00,
    REST: 0
  };

  // ---------- Build note sequences into {start, end, freq} lists ----------
  function buildNotes(pattern, noteDur, repeats) {
    const notes = [];
    let t = 0;
    for (let r = 0; r < repeats; r++) {
      pattern.forEach(name => {
        notes.push({ start: t, end: t + noteDur, freq: FREQ[name] });
        t += noteDur;
      });
    }
    return { notes, duration: t };
  }

  const amber = buildNotes(['C4','E4','G4','C5','G4','E4','D4','G4','C5','E4','D4','C4'], 0.42, 8);
  const bloom = buildNotes(['C4','G4','E4','A4','REST','C5','G4','E4'], 1.05, 6);
  const tides = buildNotes(['E4','G4','B4','E5','D5','B4','G4','D4'], 0.28, 13);
  const light = buildNotes(['A4','C5','E5','A4','G4','E4','C4','D4'], 0.48, 8);
  const slow  = buildNotes(['C4','REST','G4','REST','E4','REST','A4','REST'], 1.25, 6);

  const tracks = [
    { title: "Amber Skyline",        artist: "Nocturne Collective", waveform: "triangle", ...amber },
    { title: "Static Bloom",         artist: "Lowlight Radio",      waveform: "sine",     ...bloom },
    { title: "Paper Tides",          artist: "Marram & Co.",        waveform: "square",   ...tides },
    { title: "Second Hand Light",    artist: "Velour Systems",      waveform: "triangle", ...light },
    { title: "Slow Static",          artist: "Nocturne Collective", waveform: "sine",     ...slow }
  ];

  // ---------- DOM refs ----------
  const vinyl = document.getElementById('vinyl');
  const tonearm = document.getElementById('tonearm');
  const label = document.getElementById('label');
  const trackTitleEl = document.getElementById('track-title');
  const trackArtistEl = document.getElementById('track-artist');
  const trackCountEl = document.getElementById('track-count');
  const playBtn = document.getElementById('play-btn');
  const playIcon = document.getElementById('play-icon');
  const pauseIcon = document.getElementById('pause-icon');
  const prevBtn = document.getElementById('prev-btn');
  const nextBtn = document.getElementById('next-btn');
  const progressBar = document.getElementById('progress-bar');
  const currentTimeEl = document.getElementById('current-time');
  const durationTimeEl = document.getElementById('duration-time');
  const volumeBar = document.getElementById('volume-bar');
  const autoplayToggle = document.getElementById('autoplay-toggle');
  const playlistEl = document.getElementById('playlist');

  // ---------- Audio engine state ----------
  let audioCtx = null;
  let masterGain = null;
  let scheduledNodes = [];
  let currentIndex = 0;
  let isPlaying = false;
  let playStartCtxTime = 0;   // ctx time that corresponds to track-time 0
  let pausedAt = 0;           // track-time elapsed when paused
  let rafId = null;
  let isSeeking = false;

  function ensureAudioCtx() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = parseFloat(volumeBar.value);
      masterGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  }

  function stopScheduledNodes() {
    scheduledNodes.forEach(osc => {
      try { osc.stop(); } catch (e) {}
      try { osc.disconnect(); } catch (e) {}
    });
    scheduledNodes = [];
  }

  function renderPlaylist() {
    playlistEl.innerHTML = '';
    tracks.forEach((track, i) => {
      const li = document.createElement('li');
      li.className = i === currentIndex ? 'active' : '';
      li.innerHTML = `
        <span class="idx">${(i + 1).toString().padStart(2, '0')}</span>
        <div class="meta">
          <div class="p-title">${track.title}</div>
          <div class="p-artist">${track.artist}</div>
        </div>
        <div class="eq"><span></span><span></span><span></span></div>
        <span class="p-duration">${formatTime(track.duration)}</span>
      `;
      li.addEventListener('click', () => loadTrack(i, true));
      playlistEl.appendChild(li);
    });
  }

  function setPlayingUI(playing) {
    vinyl.classList.toggle('spinning', playing);
    tonearm.classList.toggle('active', playing);
    playIcon.style.display = playing ? 'none' : 'block';
    pauseIcon.style.display = playing ? 'block' : 'none';
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function loadTrack(index, autoPlay) {
    stopScheduledNodes();
    cancelProgressLoop();
    currentIndex = (index + tracks.length) % tracks.length;
    pausedAt = 0;
    const track = tracks[currentIndex];

    trackTitleEl.textContent = track.title;
    trackArtistEl.textContent = track.artist;
    trackCountEl.textContent = `${(currentIndex + 1).toString().padStart(2, '0')} / ${tracks.length.toString().padStart(2, '0')}`;
    label.textContent = track.title.charAt(0);
    progressBar.max = track.duration;
    progressBar.value = 0;
    currentTimeEl.textContent = '0:00';
    durationTimeEl.textContent = formatTime(track.duration);
    renderPlaylist();
    setPlayingUI(false);

    if (autoPlay) {
      ensureAudioCtx();
      playFromOffset(0);
    }
  }

  function playFromOffset(offset) {
    ensureAudioCtx();
    stopScheduledNodes();
    const track = tracks[currentIndex];
    const now = audioCtx.currentTime + 0.05;
    playStartCtxTime = now - offset;

    track.notes.forEach(n => {
      if (n.end <= offset) return;
      const noteStartOffset = Math.max(n.start, offset);
      const startCtxTime = now + (noteStartOffset - offset);
      const endCtxTime = now + (n.end - offset);
      const dur = endCtxTime - startCtxTime;
      if (n.freq > 0 && dur > 0.01) {
        const osc = audioCtx.createOscillator();
        osc.type = track.waveform;
        osc.frequency.value = n.freq;
        const g = audioCtx.createGain();
        const peak = 0.22;
        const attack = Math.min(0.03, dur / 4);
        const release = Math.min(0.09, dur / 3);
        g.gain.setValueAtTime(0, startCtxTime);
        g.gain.linearRampToValueAtTime(peak, startCtxTime + attack);
        g.gain.setValueAtTime(peak, Math.max(startCtxTime + attack, endCtxTime - release));
        g.gain.linearRampToValueAtTime(0, endCtxTime);
        osc.connect(g);
        g.connect(masterGain);
        osc.start(startCtxTime);
        osc.stop(endCtxTime + 0.02);
        scheduledNodes.push(osc);
      }
    });

    isPlaying = true;
    setPlayingUI(true);
    startProgressLoop();
  }

  function pausePlayback() {
    if (!audioCtx) return;
    pausedAt = Math.min(audioCtx.currentTime - playStartCtxTime, tracks[currentIndex].duration);
    stopScheduledNodes();
    isPlaying = false;
    setPlayingUI(false);
    cancelProgressLoop();
  }

  function togglePlay() {
    if (isPlaying) {
      pausePlayback();
    } else {
      ensureAudioCtx();
      playFromOffset(pausedAt >= tracks[currentIndex].duration ? 0 : pausedAt);
    }
  }

  function playNext() {
    loadTrack(currentIndex + 1, true);
  }

  function playPrev() {
    const elapsed = isPlaying ? (audioCtx.currentTime - playStartCtxTime) : pausedAt;
    if (elapsed > 3) {
      loadTrack(currentIndex, true);
    } else {
      loadTrack(currentIndex - 1, true);
    }
  }

  function startProgressLoop() {
    cancelProgressLoop();
    function tick() {
      if (!isPlaying) return;
      const track = tracks[currentIndex];
      const elapsed = audioCtx.currentTime - playStartCtxTime;
      if (elapsed >= track.duration) {
        if (autoplayToggle.checked) {
          playNext();
        } else {
          stopScheduledNodes();
          isPlaying = false;
          pausedAt = track.duration;
          progressBar.value = track.duration;
          currentTimeEl.textContent = formatTime(track.duration);
          setPlayingUI(false);
        }
        return;
      }
      if (!isSeeking) {
        progressBar.value = elapsed;
        currentTimeEl.textContent = formatTime(elapsed);
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
  }

  function cancelProgressLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  // ---------- Event wiring ----------
  playBtn.addEventListener('click', togglePlay);
  nextBtn.addEventListener('click', playNext);
  prevBtn.addEventListener('click', playPrev);

  progressBar.addEventListener('input', () => {
    isSeeking = true;
    currentTimeEl.textContent = formatTime(parseFloat(progressBar.value));
  });

  progressBar.addEventListener('change', () => {
    const offset = parseFloat(progressBar.value);
    pausedAt = offset;
    if (isPlaying) {
      playFromOffset(offset);
    }
    isSeeking = false;
  });

  volumeBar.addEventListener('input', () => {
    if (masterGain) masterGain.gain.value = parseFloat(volumeBar.value);
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.target === document.body) {
      e.preventDefault();
      togglePlay();
    } else if (e.code === 'ArrowRight') {
      playNext();
    } else if (e.code === 'ArrowLeft') {
      playPrev();
    }
  });

  // ---------- Init ----------
  loadTrack(0, false);
})();
