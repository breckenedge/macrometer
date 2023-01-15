function formatDate(d) {
  const year = d.getFullYear();
  const month = (d.getMonth() + 1).toString().padStart(2, "0");
  const date = d.getDate().toString().padStart(2, "0");
  return `${year}-${month}-${date}`;
}

function storeObject(key, object) {
  localStorage.setItem(key, JSON.stringify(object));
}

function getObject(key) {
  const objectJSON = localStorage.getItem(key)
  if (!objectJSON) { return };
  return JSON.parse(objectJSON);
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
  const settingsForm = document.getElementById("settings");
  const settingsFields = {
    calories: document.getElementById("settings.calories"),
    carb: document.getElementById("settings.carb"),
    protein: document.getElementById("settings.protein"),
    fat: document.getElementById("settings.fat"),
    nutritionxApiId: document.getElementById("settings.nutritionx-api-id"),
    nutritionxApiKey: document.getElementById("settings.nutritionx-api-key"),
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
  const searchResultsOutlet = document.getElementById("search-results");
  const trackForm = document.getElementById("track");
  const history = document.getElementById("history");
  const searchResultsContainer = document.getElementById("search-results-container");

  searchQueryField.addEventListener("keyup", debounce(querySearchResults, 300));

  function querySearchResults(event) {
    event.preventDefault();
    const { nutritionxApiId, nutritionxApiKey } = getObject("settings");

    if (!nutritionxApiId || !nutritionxApiKey) { return }

    const query = searchQueryField.value;

    if (!query || query.length < 4) {
      updateSearchResults([]);
      return
    }

    const searchUrl = `https://trackapi.nutritionix.com/v2/search/instant?query=${encodeURI(query)}`;

    fetch(searchUrl, {
      headers: {
        "x-app-id": nutritionxApiId,
        "x-app-key": nutritionxApiKey,
      }
    }).then((response) => {
      if (response.ok) { return response.json() }
      throw "Error fetching results."
    }).then((data) => {
      updateSearchResults(data);
    }).catch((error) => {
      console.error(error);
    });
  }

  function updateSearchResults(results) {
    searchResultsOutlet.innerHTML = "";

    results.common.forEach((result) => {
      const row = document.createElement("div");
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.setAttribute("type", "radio");
      input.setAttribute("name", "selected-food");
      input.setAttribute("class", "display-none");
      label.appendChild(input);
      label.appendChild(document.createTextNode(result.food_name))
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
    searchQueryField.value = result.food_name;

    const { nutritionxApiId, nutritionxApiKey } = getObject("settings");
    if (!nutritionxApiId || !nutritionxApiKey) { return }

    const itemUrl = 'https://trackapi.nutritionix.com/v2/natural/nutrients';

    fetch(itemUrl, {
      method: 'POST',
      headers: {
        "Content-Type": "application/json",
        "x-app-id": nutritionxApiId,
        "x-app-key": nutritionxApiKey,
      },
      body: JSON.stringify({
        query: result.food_name,
      }),
    }).then((response) => {
      if (response.ok) { return response.json() }
      throw "Error fetching item details"
    }).then((data) => {
      const food = data.foods[0];
      trackFields.calories.value = Math.round(food.nf_calories);
      trackFields.carb.value = Math.round(food.nf_total_carbohydrate);
      trackFields.protein.value = Math.round(food.nf_protein);
      trackFields.fat.value = Math.round(food.nf_total_fat);
      servingQuantityField.value = Math.round(food.serving_weight_grams)
      servingQuantityField.focus();
    }).catch((error) => {
      console.error(error);
    });
  }

  settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const settings = {
      calories: parseInt(settingsFields.calories.value),
      carb: parseInt(settingsFields.carb.value),
      protein: parseInt(settingsFields.protein.value),
      fat: parseInt(settingsFields.fat.value),
      nutritionxApiId: settingsFields.nutritionxApiId.value,
      nutritionxApiKey: settingsFields.nutritionxApiKey.value,
    }
    storeObject("settings", settings);
    loadRemaining();
  });

  function storeEvent({date, foodName, calories, carb, protein, fat}) {
    const events = getObject("events") || {};
    events[Date.now()] = {date: formatDate(date), foodName, calories, carb, protein, fat};
    storeObject("events", events);
  }

  trackForm.addEventListener("submit", (event) => {
    event.preventDefault();

    const date = new Date();
    const foodName = trackFields.foodName.value;
    const calories = parseInt(trackFields.calories.value);
    const carb = parseInt(trackFields.carb.value);
    const protein = parseInt(trackFields.protein.value);
    const fat = parseInt(trackFields.fat.value);

    storeEvent({date, foodName, calories, carb, protein, fat});

    ["foodName", "calories", "carb", "protein", "fat"].forEach((fieldName) => {
      trackFields[fieldName].value = "";
    });

    servingQuantityField.value = "";

    hideSearchResults();
    loadHistory();
    loadRemaining();
  });

  function loadSettings() {
    const settings = getObject("settings") || {};

    ["calories", "carb", "protein", "fat", "nutritionxApiId", "nutritionxApiKey"].forEach((fieldName) => {
      if (!settings[fieldName]) { return }

      settingsFields[fieldName].value = settings[fieldName];
    });
  }

  function deleteEvent(event, key) {
    if (confirm("Are you sure?")) {
      const events = getObject("events") || {};
      delete(events[key]);
      storeObject("events", events);
    };
    loadHistory();
    loadRemaining();
  };

  function loadHistory() {
    history.innerHTML = "";

    const events = getObject("events") || {};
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

  function loadRemaining({flash = true} = {}) {
    const events = getObject("events") || {};
    const settings = getObject("settings") || {};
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

  loadSettings();
  loadHistory();
  loadRemaining({flash: false});

  // Prevent Safari trying to fill out these fields.
  setTimeout(() => {
    settingsFields.nutritionxApiId.removeAttribute("disabled");
    settingsFields.nutritionxApiKey.removeAttribute("disabled");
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
