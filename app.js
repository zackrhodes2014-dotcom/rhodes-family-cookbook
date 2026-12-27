(() => {
  const picker = document.getElementById("picker");
  const recipeEl = document.getElementById("recipe");
  const cardsEl = document.getElementById("cards");
  const filtersEl = document.getElementById("filters");
  const searchEl = document.getElementById("search");
  const countEl = document.getElementById("count");
  const emptyEl = document.getElementById("empty");
  const loadError = document.getElementById("load-error");

  let recipes = [];
  let activeCategory = "All";
  let scale = 1;
  const checks = loadChecks();
  const stepChecks = loadStepChecks();
  const speechSupported = "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
  let activeSpeakButton = null;
  let speakGeneration = 0;
  let currentUtterance = null;
  let speechStarted = false;
  let speechWatch = null;
  let audioManifest = {};
  let audioGeneration = 0;
  const AUDIO_VERSION = "20261227a";
  const audioEl = document.getElementById("cookbook-audio") || new Audio();
  audioEl.id = "cookbook-audio";
  audioEl.preload = "auto";
  audioEl.muted = false;
  audioEl.volume = 1;
  audioEl.setAttribute("playsinline", "");
  audioEl.setAttribute("webkit-playsinline", "");
  if (!audioEl.isConnected) document.body.appendChild(audioEl);
  let audioContext = null;
  let currentSource = null;
  let audioWatch = null;
  let fallbackStarted = false;

  const SCALES = [
    { label: "Half", value: 0.5 },
    { label: "Standard", value: 1 },
    { label: "Double", value: 2 },
  ];

  function loadChecks() {
    try {
      return JSON.parse(localStorage.getItem("rhodes-cookbook-checks") || "{}");
    } catch {
      return {};
    }
  }

  function saveChecks() {
    try {
      localStorage.setItem("rhodes-cookbook-checks", JSON.stringify(checks));
    } catch {
      /* private mode */
    }
  }

  function loadStepChecks() {
    try {
      return JSON.parse(localStorage.getItem("rhodes-cookbook-steps") || "{}");
    } catch {
      return {};
    }
  }

  function saveStepChecks() {
    try {
      localStorage.setItem("rhodes-cookbook-steps", JSON.stringify(stepChecks));
    } catch {
      /* private mode */
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function categories() {
    const seen = [];
    for (const recipe of recipes) {
      if (recipe.category && !seen.includes(recipe.category)) seen.push(recipe.category);
    }
    return ["All", ...seen];
  }

  function haystack(recipe) {
    const ingredients = (recipe.ingredientGroups || [])
      .flatMap((group) => [group.name, ...(group.items || [])])
      .join(" ");
    return [recipe.title, recipe.category, recipe.summary, ingredients].join(" ").toLowerCase();
  }

  function filtered() {
    const q = searchEl.value.trim().toLowerCase();
    return recipes.filter((recipe) => {
      const catOk = activeCategory === "All" || recipe.category === activeCategory;
      const textOk = !q || haystack(recipe).includes(q);
      return catOk && textOk;
    });
  }

  function renderFilters() {
    filtersEl.innerHTML = categories()
      .map((name) => {
        const pressed = name === activeCategory ? "true" : "false";
        return '<button type="button" class="pill" data-category="' + escapeHtml(name) + '" aria-pressed="' + pressed + '">' + escapeHtml(name) + "</button>";
      })
      .join("");
  }

  function renderCards() {
    const list = filtered();
    countEl.textContent = list.length === 1 ? "1 recipe" : list.length + " recipes";
    emptyEl.hidden = list.length !== 0;
    cardsEl.innerHTML = list
      .map((recipe) => {
        return (
          '<a class="card" href="#' + encodeURIComponent(recipe.id) + '">' +
          '<span class="badge">' + escapeHtml(recipe.category) + "</span>" +
          "<h2>" + escapeHtml(recipe.title) + "</h2>" +
          "<p>" + escapeHtml(recipe.summary) + "</p>" +
          '<div class="meta">' +
          "<span>Prep " + escapeHtml(recipe.prep) + "</span>" +
          "<span>Cook " + escapeHtml(recipe.cook) + "</span>" +
          "<span>Serves " + escapeHtml(recipe.servings) + "</span>" +
          "</div></a>"
        );
      })
      .join("");
  }

  const UNICODE = {
    "½": 1 / 2,
    "⅓": 1 / 3,
    "⅔": 2 / 3,
    "¼": 1 / 4,
    "¾": 3 / 4,
    "⅛": 1 / 8,
    "⅜": 3 / 8,
    "⅝": 5 / 8,
    "⅞": 7 / 8,
  };

  function parseLeadingQuantity(text) {
    const mixed = text.match(/^(\d+)\s+(\d+)\/(\d+)\b/);
    if (mixed) {
      return { value: Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]), length: mixed[0].length };
    }
    const frac = text.match(/^(\d+)\/(\d+)\b/);
    if (frac) {
      return { value: Number(frac[1]) / Number(frac[2]), length: frac[0].length };
    }
    const uni = text.match(/^([½⅓⅔¼¾⅛⅜⅝⅞])/);
    if (uni) {
      return { value: UNICODE[uni[1]], length: uni[0].length };
    }
    const num = text.match(/^(\d+(?:\.\d+)?)/);
    if (num) {
      return { value: Number(num[1]), length: num[0].length };
    }
    return null;
  }

  function formatQuantity(n) {
    if (!Number.isFinite(n)) return "";
    const sign = n < 0 ? "-" : "";
    n = Math.abs(n);
    let whole = Math.floor(n + 1e-9);
    let frac = n - whole;
    if (frac > 0.98) {
      whole += 1;
      frac = 0;
    }
    if (frac < 0.02) return sign + String(whole);

    const candidates = [
      [1, 8], [1, 6], [1, 4], [1, 3], [3, 8], [1, 2],
      [5, 8], [2, 3], [3, 4], [5, 6], [7, 8],
    ];
    let best = null;
    let bestDiff = Infinity;
    for (const pair of candidates) {
      const diff = Math.abs(frac - pair[0] / pair[1]);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = pair;
      }
    }
    if (bestDiff > 0.03) {
      const rounded = Math.round(n * 100) / 100;
      return sign + String(rounded);
    }
    const fracText = best[0] + "/" + best[1];
    return sign + (whole ? whole + " " + fracText : fracText);
  }

  const PLURALS = {
    cup: "cups",
    cups: "cups",
    can: "cans",
    cans: "cans",
    egg: "eggs",
    eggs: "eggs",
    packet: "packets",
    packets: "packets",
    bun: "buns",
    buns: "buns",
    lb: "lbs",
    lbs: "lbs",
  };
  const SINGULARS = {
    cups: "cup",
    cup: "cup",
    cans: "can",
    can: "can",
    eggs: "egg",
    egg: "egg",
    packets: "packet",
    packet: "packet",
    buns: "bun",
    bun: "bun",
    lbs: "lb",
    lb: "lb",
  };

  function adjustNoun(rest, qty) {
    const singular = qty > 0 && qty <= 1;
    let changed = false;
    return rest.replace(/\b([A-Za-z]+)\b/g, (word, _unused, offset, whole) => {
      if (changed || offset > 28) return word;
      const lower = word.toLowerCase();
      if (!SINGULARS[lower] && !PLURALS[lower]) return word;
      const after = whole.slice(offset + word.length);
      // "egg noodles" uses egg as an adjective, not a count.
      if ((lower === "egg" || lower === "eggs") && /^\s+noodles\b/i.test(after)) return word;
      changed = true;
      let next = word;
      if (singular && SINGULARS[lower]) next = SINGULARS[lower];
      if (!singular && PLURALS[lower]) next = PLURALS[lower];
      if (word[0] === word[0].toUpperCase()) next = next[0].toUpperCase() + next.slice(1);
      return next;
    });
  }

  function scaleIngredient(text, factor) {
    if (factor === 1) return text;
    const parsed = parseLeadingQuantity(text);
    if (!parsed) return text;
    const qty = parsed.value * factor;
    const rest = adjustNoun(text.slice(parsed.length), qty);
    return formatQuantity(qty) + rest;
  }

  function scaleServings(text, factor) {
    if (factor === 1) return text;
    return text.replace(/\d+(?:\.\d+)?/g, (num) => formatQuantity(Number(num) * factor));
  }

  function checkedSet(id) {
    if (!checks[id]) checks[id] = {};
    return checks[id];
  }

  function stepSet(id) {
    if (!stepChecks[id]) stepChecks[id] = {};
    return stepChecks[id];
  }

  function paintStep(button, done) {
    button.setAttribute("aria-checked", done ? "true" : "false");
    button.classList.toggle("is-done", done);
    const num = button.querySelector(".step-num");
    if (num) num.textContent = done ? "✓" : button.dataset.number;
  }


  const SPEAKER_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M4 9.2v5.6h3.4L12 18.6V5.4L7.4 9.2H4z" fill="currentColor"/>' +
    '<path d="M15.2 8.6a4.2 4.2 0 0 1 0 6.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '<path d="M17.8 6.2a7.4 7.4 0 0 1 0 11.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    "</svg>";

  function speakButton(label, speech, audioKey) {
    return (
      '<button type="button" class="speak" aria-label="' + escapeHtml(label) + '" data-speech="' + escapeHtml(speech) + '" data-audio-key="' + escapeHtml(audioKey) + '">' +
      SPEAKER_ICON +
      "</button>"
    );
  }

  function clearSpeakingHighlight() {
    if (activeSpeakButton) {
      activeSpeakButton.classList.remove("is-speaking");
      const label = activeSpeakButton.dataset.label;
      if (label) activeSpeakButton.setAttribute("aria-label", label);
      activeSpeakButton = null;
    }
    document.querySelectorAll(".speak.is-speaking").forEach((button) => {
      button.classList.remove("is-speaking");
    });
  }

  function speechIsBusy() {
    if (!speechSupported) return false;
    try {
      return Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
    } catch {
      return false;
    }
  }

  function cancelSpeechIfBusy() {
    // Calling cancel() when nothing is queued can drop the next utterance
    // on Safari/WebKit and some Chromium builds.
    if (!speechIsBusy()) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }

  function clearSpeechWatch() {
    if (speechWatch) {
      clearTimeout(speechWatch);
      speechWatch = null;
    }
  }

  function showSpeechStatus(message) {
    let status = document.getElementById("speech-status");
    if (!status) {
      status = document.createElement("p");
      status.id = "speech-status";
      status.className = "speech-status";
      status.setAttribute("role", "status");
      const host = recipeEl.hidden ? document.querySelector("main") : recipeEl;
      host.appendChild(status);
    }
    status.hidden = !message;
    status.textContent = message || "";
  }

  function hideSpeechStatus() {
    const status = document.getElementById("speech-status");
    if (status) {
      status.hidden = true;
      status.textContent = "";
    }
  }

  function clearAudioWatch() {
    if (audioWatch) {
      clearTimeout(audioWatch);
      audioWatch = null;
    }
  }

  function stopBuffer() {
    if (!currentSource) return;
    try {
      currentSource.onended = null;
      currentSource.stop();
    } catch {
      /* already stopped */
    }
    currentSource = null;
  }

  function stopAudio() {
    audioGeneration += 1;
    fallbackStarted = false;
    clearAudioWatch();
    stopBuffer();
    try {
      audioEl.pause();
      audioEl.removeAttribute("src");
    } catch {
      /* ignore */
    }
  }

  function audioErrorText(error) {
    if (!error) return "unknown";
    if (typeof error === "string") return error;
    const name = error.name || "";
    const code = error.code != null ? String(error.code) : "";
    const message = error.message || "";
    return [name, code, message].filter(Boolean).join(" ") || "unknown";
  }

  function showAudioError(error) {
    clearSpeakingHighlight();
    showSpeechStatus("Audio error: " + audioErrorText(error));
  }

  function unlockAudioContext() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioContext) audioContext = new Ctor();
    if (audioContext.state === "suspended") {
      try {
        const resumed = audioContext.resume();
        if (resumed && typeof resumed.catch === "function") resumed.catch(() => {});
      } catch {
        /* ignore */
      }
    }
    return audioContext;
  }

  function decodeBuffer(ctx, data) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ok = (buffer) => {
        if (!settled) {
          settled = true;
          resolve(buffer);
        }
      };
      const bad = (error) => {
        if (!settled) {
          settled = true;
          reject(error || new Error("decode failed"));
        }
      };
      try {
        const result = ctx.decodeAudioData(data, ok, bad);
        if (result && typeof result.then === "function") result.then(ok, bad);
      } catch (error) {
        bad(error);
      }
    });
  }

  function playWithWebAudio(button, src, generation) {
    if (generation !== audioGeneration || fallbackStarted) return;
    fallbackStarted = true;
    clearAudioWatch();
    try {
      audioEl.pause();
    } catch {
      /* ignore */
    }
    const ctx = unlockAudioContext();
    if (!ctx) {
      showAudioError("AudioContext unavailable");
      return;
    }
    const url = src + (src.includes("?") ? "&" : "?") + "v=" + AUDIO_VERSION;
    fetch(url, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.arrayBuffer();
      })
      .then((data) => decodeBuffer(ctx, data.slice(0)))
      .then((buffer) => {
        if (generation !== audioGeneration) return;
        const startSource = () => {
          if (generation !== audioGeneration) return;
          stopBuffer();
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          source.onended = () => {
            if (generation !== audioGeneration) return;
            currentSource = null;
            clearSpeakingHighlight();
          };
          currentSource = source;
          source.start(0);
          markSpeaking(button);
        };
        if (ctx.state === "suspended") {
          const resumed = ctx.resume();
          if (resumed && typeof resumed.then === "function") resumed.then(startSource, (error) => showAudioError(error));
          else startSource();
        } else {
          startSource();
        }
      })
      .catch((error) => {
        if (generation !== audioGeneration) return;
        showAudioError(error);
      });
  }

  function stopSpeech() {
    speakGeneration += 1;
    clearSpeechWatch();
    stopAudio();
    cancelSpeechIfBusy();
    currentUtterance = null;
    speechStarted = false;
    clearSpeakingHighlight();
  }

  function clipFor(button) {
    const key = button.dataset.audioKey;
    if (!key || !audioManifest[key]) return "";
    return audioManifest[key];
  }

  function markSpeaking(button) {
    button.dataset.label = button.getAttribute("aria-label") || "";
    button.classList.add("is-speaking");
    button.setAttribute("aria-label", "Stop reading");
    activeSpeakButton = button;
  }

  function playClip(button, src) {
    const generation = audioGeneration;
    hideSpeechStatus();
    markSpeaking(button);
    unlockAudioContext();
    fallbackStarted = false;
    audioEl.muted = false;
    audioEl.volume = 1;
    const url = src + (src.includes("?") ? "&" : "?") + "v=" + AUDIO_VERSION;
    audioEl.src = url;
    try {
      audioEl.currentTime = 0;
    } catch {
      /* ignore */
    }
    let playResult;
    try {
      playResult = audioEl.play();
    } catch (error) {
      playWithWebAudio(button, src, generation);
      return;
    }
    if (playResult && typeof playResult.catch === "function") {
      playResult.catch((error) => {
        if (generation !== audioGeneration) return;
        if (error && error.name === "AbortError") return;
        playWithWebAudio(button, src, generation);
      });
    }
    clearAudioWatch();
    audioWatch = setTimeout(() => {
      if (generation !== audioGeneration || fallbackStarted) return;
      if (currentSource) return;
      if (!audioEl.paused && audioEl.currentTime > 0) return;
      playWithWebAudio(button, src, generation);
    }, 1200);
  }

  audioEl.addEventListener("ended", () => {
    if (currentSource || fallbackStarted) return;
    clearSpeakingHighlight();
  });
  audioEl.addEventListener("playing", () => {
    if (audioEl.currentTime > 0) clearAudioWatch();
  });
  audioEl.addEventListener("timeupdate", () => {
    if (audioEl.currentTime > 0) clearAudioWatch();
  });
  audioEl.addEventListener("error", () => {
    if (!audioEl.getAttribute("src")) return;
    if (fallbackStarted) return;
    const button = activeSpeakButton;
    const src = audioEl.getAttribute("src");
    if (!button || !src) return;
    playWithWebAudio(button, src.replace(/[?&]v=[^&]+$/, ""), audioGeneration);
  });

  function pickLocalVoice() {
    if (!speechSupported) return null;
    let voices = [];
    try {
      voices = window.speechSynthesis.getVoices() || [];
    } catch {
      return null;
    }
    return voices.find((voice) => {
      if (!voice || !voice.localService) return false;
      const lang = String(voice.lang || "").toLowerCase().replace("_", "-");
      return lang === "en-us" || lang.startsWith("en-us-");
    }) || null;
  }

  function speakLine(button) {
    const sameButton = activeSpeakButton === button;
    const audioPlaying = sameButton && !audioEl.paused && Boolean(audioEl.getAttribute("src"));
    const stopping = sameButton && (button.classList.contains("is-speaking") || audioPlaying || speechIsBusy());
    const clip = clipFor(button);
    stopSpeech();
    if (stopping) return;

    if (clip) {
      playClip(button, clip);
      return;
    }

    if (!speechSupported) {
      showSpeechStatus("Couldn't play that line. Check the volume and tap the speaker again.");
      return;
    }

    const text = button.dataset.speech || "";
    if (!text) return;

    hideSpeechStatus();
    const generation = speakGeneration;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.volume = 1;
    utterance.pitch = 1;
    utterance.rate = 0.97;
    const voice = pickLocalVoice();
    if (voice) utterance.voice = voice;
    currentUtterance = utterance;
    speechStarted = false;

    const finish = () => {
      if (generation !== speakGeneration) return;
      clearSpeechWatch();
      currentUtterance = null;
      clearSpeakingHighlight();
    };
    utterance.onstart = () => {
      if (generation !== speakGeneration) return;
      speechStarted = true;
      clearSpeechWatch();
    };
    utterance.onend = finish;
    utterance.onerror = (event) => {
      if (generation !== speakGeneration) return;
      const reason = event && event.error;
      finish();
      if (reason === "interrupted" || reason === "canceled" || reason === "cancelled") return;
      showSpeechStatus("This browser couldn't read that line aloud. Check the volume, or open the cookbook in Safari or Chrome.");
    };

    button.dataset.label = button.getAttribute("aria-label") || "";
    button.classList.add("is-speaking");
    button.setAttribute("aria-label", "Stop reading");
    activeSpeakButton = button;

    try {
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    } catch {
      /* ignore */
    }

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      finish();
      showSpeechStatus("This browser couldn't read that line aloud. Check the volume, or open the cookbook in Safari or Chrome.");
      return;
    }

    speechWatch = setTimeout(() => {
      if (generation !== speakGeneration) return;
      if (speechStarted) return;
      if (speechIsBusy()) return;
      clearSpeakingHighlight();
      currentUtterance = null;
      showSpeechStatus("This browser didn't start reading aloud. Check the volume, or open the cookbook in Safari or Chrome.");
    }, 1500);
  }

  function bindSpeakButtons() {
    recipeEl.querySelectorAll(".speak").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        speakLine(button);
      });
    });
  }

  function renderRecipe(recipe) {
    stopSpeech();
    const groups = recipe.ingredientGroups || [];
    let index = 0;
    const groupHtml = groups
      .map((group, groupIndex) => {
        const heading = group.name ? '<h3 class="group-name">' + escapeHtml(group.name) + "</h3>" : "";
        const items = (group.items || [])
          .map((item, itemIndex) => {
            const key = String(index);
            const scaled = scaleIngredient(item, scale);
            const isChecked = Boolean(checkedSet(recipe.id)[key]);
            index += 1;
            return (
              '<li class="ing-row">' +
              '<label class="ing">' +
              '<input type="checkbox" data-key="' + key + '"' + (isChecked ? " checked" : "") + ">" +
              "<span>" + escapeHtml(scaled) + "</span>" +
              "</label>" +
              speakButton("Read ingredient aloud", scaled, recipe.id + "|ing|" + groupIndex + "|" + itemIndex + "|" + scale) +
              "</li>"
            );
          })
          .join("");
        return heading + '<ul class="ingredients">' + items + "</ul>";
      })
      .join("");

    const scaleButtons = SCALES.map((option) => {
      const pressed = option.value === scale ? "true" : "false";
      return '<button type="button" class="scale-btn" data-scale="' + option.value + '" aria-pressed="' + pressed + '">' + option.label + "</button>";
    }).join("");

    const steps = (recipe.steps || [])
      .map((step, stepIndex) => {
        const done = Boolean(stepSet(recipe.id)[String(stepIndex)]);
        const number = String(stepIndex + 1);
        return (
          '<li class="step-row">' +
          '<button type="button" class="step' + (done ? " is-done" : "") + '" role="checkbox" aria-checked="' + (done ? "true" : "false") + '" data-step="' + stepIndex + '" data-number="' + number + '">' +
          '<span class="step-num" aria-hidden="true">' + (done ? "✓" : number) + "</span>" +
          '<span class="step-text"><span class="sr-only">Step ' + number + ": </span>" + escapeHtml(step) + "</span>" +
          "</button>" +
          speakButton("Read step " + number + " aloud", "Step " + number + ". " + step, recipe.id + "|step|" + stepIndex) +
          "</li>"
        );
      })
      .join("");
    const serves = scaleServings(String(recipe.servings), scale);
    const scaleLabel = scale === 0.5 ? "Half batch" : scale === 2 ? "Double batch" : "Standard batch";

    recipeEl.innerHTML =
      '<a class="back" href="#recipes">← Back to Recipes</a>' +
      '<div class="recipe-hero">' +
      '<span class="badge">' + escapeHtml(recipe.category) + "</span>" +
      '<h2 class="recipe-title">' + escapeHtml(recipe.title) + "</h2>" +
      '<p class="summary">' + escapeHtml(recipe.summary) + "</p>" +
      '<div class="meta">' +
      "<span>Prep " + escapeHtml(recipe.prep) + "</span>" +
      "<span>Cook " + escapeHtml(recipe.cook) + "</span>" +
      "<span>Serves " + escapeHtml(serves) + "</span>" +
      "</div></div>" +
      '<section class="panel" aria-labelledby="batch-heading">' +
      '<h2 id="batch-heading">Batch size</h2>' +
      '<div class="scaler" role="group" aria-label="Batch size">' + scaleButtons + "</div>" +
      '<p class="scale-note">' + scaleLabel + " · serves " + escapeHtml(serves) + "</p>" +
      "</section>" +
      '<section class="panel" aria-labelledby="ing-heading">' +
      '<h2 id="ing-heading">Ingredients</h2>' +
      groupHtml +
      '<button type="button" class="reset" id="reset-checks">Reset checks</button>' +
      "</section>" +
      '<section class="panel" aria-labelledby="steps-heading">' +
      '<div class="section-head">' +
      '<h2 id="steps-heading">Steps</h2>' +
      '<button type="button" class="reset" id="reset-steps">Reset steps</button>' +
      "</div>" +
      '<p class="steps-hint">Tap a step when you finish it.</p>' +
      '<ol class="steps">' + steps + "</ol>" +
      "</section>" +
      (recipe.tip
        ? '<section class="panel tip" aria-labelledby="tip-heading"><h2 id="tip-heading">Kitchen Tip</h2><p>' + escapeHtml(recipe.tip) + "</p></section>"
        : "");

    recipeEl.querySelectorAll(".scale-btn").forEach((button) => {
      button.addEventListener("click", () => {
        scale = Number(button.dataset.scale);
        renderRecipe(recipe);
      });
    });

    recipeEl.querySelectorAll('.ing input[type="checkbox"]').forEach((box) => {
      box.addEventListener("change", () => {
        checkedSet(recipe.id)[box.dataset.key] = box.checked;
        saveChecks();
      });
    });

    const reset = document.getElementById("reset-checks");
    reset.addEventListener("click", () => {
      checks[recipe.id] = {};
      saveChecks();
      renderRecipe(recipe);
    });

    recipeEl.querySelectorAll(".step").forEach((button) => {
      button.addEventListener("click", () => {
        const key = button.dataset.step;
        const done = button.getAttribute("aria-checked") !== "true";
        stepSet(recipe.id)[key] = done;
        saveStepChecks();
        paintStep(button, done);
      });
    });

    const resetSteps = document.getElementById("reset-steps");
    resetSteps.addEventListener("click", () => {
      stepChecks[recipe.id] = {};
      saveStepChecks();
      recipeEl.querySelectorAll(".step").forEach((button) => paintStep(button, false));
    });

    bindSpeakButtons();
  }

  function currentId() {
    const raw = decodeURIComponent(location.hash.replace(/^#/, ""));
    if (!raw || raw === "recipes" || raw === "main") return "";
    return raw;
  }

  function route() {
    const id = currentId();
    const recipe = recipes.find((item) => item.id === id);
    if (recipe) {
      picker.hidden = true;
      recipeEl.hidden = false;
      document.title = recipe.title + " · Rhodes Family Cookbook";
      renderRecipe(recipe);
      window.scrollTo(0, 0);
      return;
    }
    recipeEl.hidden = true;
    recipeEl.innerHTML = "";
    picker.hidden = false;
    document.title = "Rhodes Family Cookbook";
    renderFilters();
    renderCards();
    if (id) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }

  filtersEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (!button) return;
    activeCategory = button.dataset.category;
    renderFilters();
    renderCards();
  });

  searchEl.addEventListener("input", renderCards);
  window.addEventListener("hashchange", () => {
    stopSpeech();
    hideSpeechStatus();
    scale = 1;
    route();
  });

  window.addEventListener("pagehide", stopSpeech);

  Promise.all([
    fetch("recipes.json?v=" + AUDIO_VERSION, { cache: "no-store" }).then((response) => {
      if (!response.ok) throw new Error("recipes");
      return response.json();
    }),
    fetch("audio/manifest.json?v=" + AUDIO_VERSION, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { clips: {} }))
      .catch(() => ({ clips: {} })),
  ])
    .then(([data, manifest]) => {
      recipes = Array.isArray(data) ? data : data.recipes || [];
      audioManifest = (manifest && manifest.clips) || {};
      route();
    })
    .catch(() => {
      loadError.hidden = false;
      picker.hidden = true;
    });
})();
