import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";
import {
  getFirestore,
  enableIndexedDbPersistence,
  doc,
  getDoc,
  setDoc,
  collection,
  addDoc,
  deleteDoc,
  getDocs,
} from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
const db = getFirestore(app);

// Lets the app keep working offline; syncs to Firestore once back online.
enableIndexedDbPersistence(db).catch(() => {});

let currentUser = null;

const OUNCES_TO_GRAMS = 28.3495;

function formatDate(d) {
  const year = d.getFullYear();
  const month = (d.getMonth() + 1).toString().padStart(2, "0");
  const date = d.getDate().toString().padStart(2, "0");
  return `${year}-${month}-${date}`;
}

async function getSettings() {
  const snap = await getDoc(doc(db, "users", currentUser.uid, "data", "settings"));
  return snap.exists() ? snap.data() : {};
}

async function storeSettings(settings) {
  await setDoc(doc(db, "users", currentUser.uid, "data", "settings"), settings);
}

async function getEvents() {
  const snap = await getDocs(collection(db, "users", currentUser.uid, "events"));
  const events = {};
  snap.forEach((eventDoc) => { events[eventDoc.id] = eventDoc.data(); });
  return events;
}

async function storeEvent(event) {
  await addDoc(collection(db, "users", currentUser.uid, "events"), event);
}

async function removeEvent(key) {
  await deleteDoc(doc(db, "users", currentUser.uid, "events", key));
}

function usdaServingGrams(food) {
  // Branded foods carry an explicit serving size.
  const servingSize = Number(food.servingSize);
  if (food.servingSizeUnit === "g" && servingSize > 0) {
    return Math.round(servingSize);
  }

  // Raw-ingredient entries (Foundation, SR Legacy, Survey) instead carry a
  // list of household measures (e.g. "1 medium") with a gram weight each.
  // Prefer the most commonly cited one (lowest rank) that's actually in grams.
  if (Array.isArray(food.foodMeasures) && food.foodMeasures.length > 0) {
    const measures = food.foodMeasures
      .filter((measure) => Number(measure.gramWeight) > 0)
      .sort((a, b) => (a.rank || 0) - (b.rank || 0));
    if (measures.length > 0) {
      return Math.round(Number(measures[0].gramWeight));
    }
  }

  // No portion data available at all — fall back to 100g.
  return 100;
}

async function searchUsda(query, apiKey) {
  if (!apiKey) { return [] }

  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(query)}&pageSize=10`;
  const response = await fetch(url);
  if (!response.ok) { throw new Error("USDA search failed") }
  const data = await response.json();

  return (data.foods || [])
    .map((food) => {
      const nutrientValue = (nutrientId) => {
        const nutrient = food.foodNutrients.find((n) => n.nutrientId === nutrientId);
        return nutrient ? nutrient.value : 0;
      };

      const servingGrams = usdaServingGrams(food);

      return {
        source: "USDA",
        name: food.description,
        calories: Math.round(nutrientValue(1008)),
        carb: Math.round(nutrientValue(1005)),
        protein: Math.round(nutrientValue(1003)),
        fat: Math.round(nutrientValue(1004)),
        servingGrams,
      };
    })
    .filter((result) => result.calories || result.carb || result.protein || result.fat);
}

function offServingGrams(product) {
  // Open Food Facts pre-parses the serving size into grams when it can.
  const servingQuantity = Number(product.serving_quantity);
  if (servingQuantity > 0) {
    return Math.round(servingQuantity);
  }

  // Otherwise fall back to pulling a gram amount out of the free-text
  // serving_size field, e.g. "1 bar (40g)" or "40 g".
  if (typeof product.serving_size === "string") {
    const match = product.serving_size.match(/([\d.]+)\s*g\b/i);
    if (match) {
      return Math.round(parseFloat(match[1]));
    }
  }

  return 100;
}

async function fetchWithRetry(url, { retries = 2, backoffMs = 500 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) { return response }
      if (attempt >= retries) { return response }
    } catch (error) {
      // Open Food Facts occasionally returns a 503 with no CORS headers,
      // which the browser reports as a fetch/network failure rather than
      // an HTTP error. Retry those the same as a normal 5xx.
      if (attempt >= retries) { throw error }
    }
    await new Promise((resolve) => setTimeout(resolve, backoffMs * Math.pow(2, attempt)));
  }
}

async function searchOpenFoodFacts(query) {
  const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(query)}&search_simple=1&action=process&json=1&page_size=10`;
  const response = await fetchWithRetry(url);
  if (!response.ok) { throw new Error("Open Food Facts search failed") }
  const data = await response.json();

  return (data.products || [])
    .filter((product) => product.product_name && product.nutriments)
    .map((product) => {
      const servingGrams = offServingGrams(product);

      return {
        source: "Open Food Facts",
        name: product.brands ? `${product.product_name} (${product.brands})` : product.product_name,
        calories: Math.round(product.nutriments["energy-kcal_100g"] || 0),
        carb: Math.round(product.nutriments["carbohydrates_100g"] || 0),
        protein: Math.round(product.nutriments["proteins_100g"] || 0),
        fat: Math.round(product.nutriments["fat_100g"] || 0),
        servingGrams,
      };
    });
}

function groupArrayByKey(array, key) {
  const output = {};
  array.forEach((item) => {
    if (!output[item[key]]) {
      output[item[key]] = [];
    }
    output[item[key]].push(item);
  });
  return output;
}

function debounce(fn, ms) {
  let t = { promise: null, cancel: _ => void 0 }

  return async (...args) => {
    try {
      t.cancel();
      t = defer(ms);
      await t.promise;
      await fn(...args);
    }
    catch (_) { }
  }
}

function defer(ms) {
  let cancel, promise = new Promise((resolve, reject) => {
    cancel = reject;
    setTimeout(resolve, ms);
  })
  return { promise, cancel }
}

window.addEventListener("DOMContentLoaded", () => {
  const authView = document.getElementById("auth-view");
  const appView = document.getElementById("app-view");
  const authGoogleBtn = document.getElementById("auth-google-btn");
  const authError = document.getElementById("auth-error");
  const accountEmail = document.getElementById("account-email");
  const signOutBtn = document.getElementById("sign-out-btn");

  const settingsForm = document.getElementById("settings");
  const settingsFields = {
    calories: document.getElementById("settings.calories"),
    carb: document.getElementById("settings.carb"),
    protein: document.getElementById("settings.protein"),
    fat: document.getElementById("settings.fat"),
    usdaApiKey: document.getElementById("settings.usda-api-key"),
  };
  const trackFields = {
    foodName: document.getElementById("track.foodName"),
    calories: document.getElementById("track.calories"),
    carb: document.getElementById("track.carb"),
    protein: document.getElementById("track.protein"),
    fat: document.getElementById("track.fat"),
  };
  const remainingFields = {
    calories: document.getElementById("remaining.calories"),
    carb: document.getElementById("remaining.carb"),
    protein: document.getElementById("remaining.protein"),
    fat: document.getElementById("remaining.fat"),
  };
  const searchQueryField = document.getElementById("track.foodName");
  const servingQuantityField = document.getElementById("track.servingQuantity")
  const servingUnitField = document.getElementById("track.servingUnit")
  const searchResultsOutlet = document.getElementById("search-results");
  const trackForm = document.getElementById("track");
  const history = document.getElementById("history");
  const searchResultsContainer = document.getElementById("search-results-container");

  let selectedFoodMacrosPer100g = null;

  function showAuthError(error) {
    authError.innerText = error.code ? error.code.replace("auth/", "").replaceAll("-", " ") : error.message;
    authError.classList.remove("display-none");
  }

  function hideAuthError() {
    authError.classList.add("display-none");
  }

  authGoogleBtn.addEventListener("click", () => {
    hideAuthError();
    signInWithPopup(auth, googleProvider).catch(showAuthError);
  });

  signOutBtn.addEventListener("click", () => {
    signOut(auth);
  });

  searchQueryField.addEventListener("keyup", debounce(querySearchResults, 300));

  async function querySearchResults(event) {
    event.preventDefault();

    const query = searchQueryField.value;

    if (!query || query.length < 3) {
      updateSearchResults([]);
      return
    }

    const { usdaApiKey } = await getSettings();

    const [usdaResults, offResults] = await Promise.all([
      searchUsda(query, usdaApiKey).catch((error) => { console.error(error); return [] }),
      searchOpenFoodFacts(query).catch((error) => { console.error(error); return [] }),
    ]);

    updateSearchResults([...usdaResults, ...offResults]);
  }

  function updateSearchResults(results) {
    searchResultsOutlet.innerHTML = "";

    results.forEach((result) => {
      const row = document.createElement("div");
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.setAttribute("type", "radio");
      input.setAttribute("name", "selected-food");
      input.setAttribute("class", "display-none");
      label.appendChild(input);
      label.appendChild(document.createTextNode(`${result.name} · ${result.source}, ${result.servingGrams}g serving`))
      input.addEventListener("click", () => selectSearchResult(result));
      row.appendChild(label);
      searchResultsOutlet.appendChild(row);
    });

    searchResultsContainer.classList.remove("display-none");
  }

  function hideSearchResults() {
    searchResultsContainer.classList.add("display-none");
    searchResultsOutlet.innerHTML = "";
  }

  searchQueryField.addEventListener("blur", () => setTimeout(hideSearchResults, 100));

  function selectSearchResult(result) {
    hideSearchResults();
    searchQueryField.value = result.name;

    selectedFoodMacrosPer100g = {
      calories: result.calories,
      carb: result.carb,
      protein: result.protein,
      fat: result.fat,
    };

    servingUnitField.value = "g";
    servingQuantityField.value = result.servingGrams;
    updateMacrosFromServing();
    servingQuantityField.focus();
  }

  function updateMacrosFromServing() {
    if (!selectedFoodMacrosPer100g) { return }

    const quantity = parseFloat(servingQuantityField.value);
    if (!quantity || quantity <= 0) { return }

    const grams = servingUnitField.value === "oz" ? quantity * OUNCES_TO_GRAMS : quantity;
    const multiplier = grams / 100;

    trackFields.calories.value = Math.round(selectedFoodMacrosPer100g.calories * multiplier);
    trackFields.carb.value = Math.round(selectedFoodMacrosPer100g.carb * multiplier);
    trackFields.protein.value = Math.round(selectedFoodMacrosPer100g.protein * multiplier);
    trackFields.fat.value = Math.round(selectedFoodMacrosPer100g.fat * multiplier);
  }

  servingQuantityField.addEventListener("input", updateMacrosFromServing);
  servingUnitField.addEventListener("change", updateMacrosFromServing);

  settingsForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const settings = {
      calories: parseInt(settingsFields.calories.value),
      carb: parseInt(settingsFields.carb.value),
      protein: parseInt(settingsFields.protein.value),
      fat: parseInt(settingsFields.fat.value),
      usdaApiKey: settingsFields.usdaApiKey.value,
    }
    await storeSettings(settings);
    loadRemaining();
  });

  trackForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const date = new Date();
    const foodName = trackFields.foodName.value;
    const calories = parseInt(trackFields.calories.value);
    const carb = parseInt(trackFields.carb.value);
    const protein = parseInt(trackFields.protein.value);
    const fat = parseInt(trackFields.fat.value);
    const servingQuantity = parseFloat(servingQuantityField.value) || null;
    const servingUnit = servingUnitField.value;

    await storeEvent({date: formatDate(date), foodName, calories, carb, protein, fat, servingQuantity, servingUnit});

    ["foodName", "calories", "carb", "protein", "fat"].forEach((fieldName) => {
      trackFields[fieldName].value = "";
    });

    servingQuantityField.value = "";
    servingUnitField.value = "g";
    selectedFoodMacrosPer100g = null;

    hideSearchResults();
    loadHistory();
    loadRemaining();
  });

  async function loadSettings() {
    const settings = await getSettings();

    ["calories", "carb", "protein", "fat", "usdaApiKey"].forEach((fieldName) => {
      if (!settings[fieldName]) { return }

      settingsFields[fieldName].value = settings[fieldName];
    });
  }

  async function deleteEvent(event, key) {
    if (confirm("Are you sure?")) {
      await removeEvent(key);
    };
    loadHistory();
    loadRemaining();
  };

  async function loadHistory() {
    history.innerHTML = "";

    const events = await getEvents();
    const eventsArray = Object.keys(events).map(key => ({ ...events[key], key: key })).sort((a, b) => a < b ? 1 : -1);
    const eventsByDate = groupArrayByKey(eventsArray, "date");

    Object.keys(eventsByDate).forEach((date) => {
      const row = document.createElement("tr");
      const data = document.createElement("th");
      data.setAttribute("colspan", 5);
      data.setAttribute("class", "label");
      data.innerText = date;
      row.appendChild(data);
      history.appendChild(row);

      const dateEvents = eventsByDate[date];
      dateEvents.forEach((event) => {
        const row = document.createElement("tr");
        ["foodName", "calories", "carb", "protein", "fat"].forEach((key) => {
          const cell = document.createElement("td");
          if (event[key]) { cell.innerText = event[key]; }
          row.appendChild(cell);
        });
        const deleteCell = document.createElement("td");
        const deleteButton = document.createElement("button");
        deleteButton.innerText = "Delete";
        deleteButton.addEventListener("click", (evt) => {
          evt.preventDefault();
          deleteEvent(evt, event.key);
        });
        deleteCell.appendChild(deleteButton);
        row.appendChild(deleteCell)
        history.appendChild(row);
      });
    });
  }

  async function loadRemaining({flash = true} = {}) {
    const events = await getEvents();
    const settings = await getSettings();
    const remaining = {
      calories: settings.calories || 0,
      carb: settings.carb || 0,
      protein: settings.protein || 0,
      fat: settings.fat || 0,
    }

    Object.keys(events).forEach((key) => {
      if (events[key].date === formatDate(new Date)) {
        remaining.calories = remaining.calories - events[key].calories;
        remaining.carb = remaining.carb - events[key].carb;
        remaining.protein = remaining.protein - events[key].protein;
        remaining.fat = remaining.fat - events[key].fat;
      }
    });

    ["calories", "carb", "protein", "fat"].forEach((macro) => {
      const remainingPercent = Math.round(remaining[macro] / settings[macro] * 100);
      remainingFields[macro].innerHTML = `${remaining[macro] || 0} <span class="label">${remainingPercent < 0 ? 0 : remainingPercent}%</span>`;
    });

    if (flash) {
      Object.keys(remainingFields).forEach((key) => {
        remainingFields[key].classList.remove("transition-color");
        remainingFields[key].classList.add("flash");
        setTimeout(() => {
          remainingFields[key].classList.add("transition-color");
          remainingFields[key].classList.remove("flash")
        }, 500);
      });
    }
  }

  onAuthStateChanged(auth, async (user) => {
    currentUser = user;

    if (user) {
      authView.classList.add("display-none");
      appView.classList.remove("display-none");
      accountEmail.innerText = user.email;
      hideAuthError();

      await loadSettings();
      await loadHistory();
      await loadRemaining({flash: false});
    } else {
      appView.classList.add("display-none");
      authView.classList.remove("display-none");
    }
  });

  // Prevent Safari trying to fill out this field.
  setTimeout(() => {
    settingsFields.usdaApiKey.removeAttribute("disabled");
  }, 1000);

  Array.from(document.getElementsByClassName("tabs")).forEach((tagContainer) => {
    const allTabs = Array.from(tagContainer.querySelectorAll(".tab-content"));
    const allTabLinks = Array.from(tagContainer.querySelectorAll(".tab-list a"))

    tagContainer.querySelectorAll(".tab-list a").forEach((tabLink) => {
      const tab = tagContainer.querySelector(tabLink.getAttribute("href"));
      const otherTabs = allTabs.filter((thisTab) => thisTab !== tab);
      const otherTabLinks = allTabLinks.filter((thisTabLink) => thisTabLink !== tabLink);

      tabLink.addEventListener("click", (event) => {
        tabLink.classList.add("active");
        tab.classList.add("active");
        otherTabLinks.forEach((tabLink) => tabLink.classList.remove("active"));
        otherTabs.forEach((tab) => tab.classList.remove("active"));
      });
    });
  });
});
