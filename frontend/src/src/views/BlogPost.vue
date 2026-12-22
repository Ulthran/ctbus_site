<script setup>
import { useRoute } from "vue-router";
import { ref, watch } from "vue";

// Terraform and dev_server.py substitute the quoted placeholder with the environment name.
const env = "ENV_NAME";
const loading = ref(true);
const notFound = ref(false);

const route = useRoute();
const component = ref(null);

async function loadComponent() {
  loading.value = true;
  notFound.value = false;
  component.value = null;
  const name = route.params.slug;
  const post = window.posts && window.posts[name];
  const isDraft = post && post.published === false && env === "main";
  if (!post || isDraft) {
    notFound.value = true;
    loading.value = false;
    return;
  }
  try {
    component.value = await window["vue3-sfc-loader"].loadModule(
      `${window.postsPath}/${name}.vue`,
      window.loaderOptions
    );
    if (!component.value) {
      notFound.value = true;
    }
  } catch (e) {
    console.error("Error loading component:", e);
    component.value = null;
    notFound.value = true;
  } finally {
    loading.value = false;
  }
}

watch(
  () => route.params.slug,
  () => {
    loadComponent();
  },
  { immediate: true }
);
</script>

<template>
  <!-- eslint-disable i18next/no-literal-string -->
  <v-container class="py-8 d-flex justify-center" v-if="loading">
    <v-progress-circular indeterminate aria-label="Loading post..." />
  </v-container>
  <component :is="component" v-else-if="component" />
  <v-container v-else-if="notFound" class="text-center py-8">
    <h1 class="text-h5 font-weight-bold mb-2">Post not found</h1>
    <p class="mb-4">That post doesn't exist or isn't published yet.</p>
    <v-btn to="/blog" variant="text">All posts</v-btn>
    <v-btn to="/" variant="text">Home</v-btn>
  </v-container>
</template>
