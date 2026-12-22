<script setup>
import { ref, onMounted } from "vue";
import Hero from "../components/Hero.vue";

const PLAYLISTS_URL = "SPOTIFY_PLAYLISTS_URL";

const monthlies = ref([]);
const loading = ref(true);
const failed = ref(false);

async function fetchMonthlyPlaylists() {
  loading.value = true;
  failed.value = false;
  try {
    const res = await fetch(PLAYLISTS_URL);
    if (!res.ok) throw new Error("Failed to fetch playlists");
    monthlies.value = await res.json();
  } catch (e) {
    console.error("Failed to fetch playlists", e);
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

onMounted(fetchMonthlyPlaylists);
</script>

<template>
  <!-- eslint-disable i18next/no-literal-string -->
  <Hero
    title="Music"
    subtitle="Music sounds good. I listen to it a lot and sometimes try to make it. Top 0.05% of Jacob Collier listeners on Spotify for 4 years running. I play piano. I've also made playlists of my new music finds every month since January 2022, follow my Spotify to listen."
  >
    <div class="d-flex justify-center my-4 mx-6">
      <v-btn
        class="p-6"
        icon
        href="https://open.spotify.com/user/charlie_bushman?si=0dd732a8d6da46b6"
        target="_blank"
        rel="noopener noreferrer"
      >
        <v-icon icon="fa-brands fa-spotify" />
      </v-btn>
      <v-btn
        class="p-6"
        icon
        href="https://0qn7o9e6pd.execute-api.us-east-1.amazonaws.com/Prod/"
        target="_blank"
        rel="noopener noreferrer"
      >
        <v-icon icon="fa-solid fa-globe" />
      </v-btn>
    </div>
    <v-container class="py-8 d-flex justify-center" v-if="loading">
      <v-progress-circular indeterminate aria-label="Loading playlists..." />
    </v-container>
    <div v-else-if="failed || !monthlies.length" class="text-center my-6">
      <p>The playlists couldn't be loaded right now.</p>
      <v-btn variant="text" @click="fetchMonthlyPlaylists">Try again</v-btn>
      <v-btn
        variant="text"
        href="https://open.spotify.com/user/charlie_bushman?si=0dd732a8d6da46b6"
        target="_blank"
        rel="noopener noreferrer"
        >Open Spotify</v-btn
      >
    </div>
    <div class="d-flex flex-wrap justify-center" v-else>
      <div v-for="p in monthlies" :key="p.name" class="text-center ma-2">
        <a
          :href="p.url"
          target="_blank"
          rel="noopener noreferrer"
          class="text-decoration-none"
        >
          <h2 class="text-subtitle-1 font-weight-bold">{{ p.name }}</h2>
          <img
            :src="p.image"
            :alt="`Cover art for the ${p.name} playlist`"
            width="80"
            height="80"
            class="rounded"
          />
        </a>
      </div>
    </div>
  </Hero>
</template>
