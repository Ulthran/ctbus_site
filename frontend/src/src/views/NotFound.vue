<script setup>
import SimplePage from "../components/SimplePage.vue";
</script>

<template>
  <!-- eslint-disable i18next/no-literal-string -->
  <SimplePage title="Page Not Found">
    <p>Sorry, we couldn't find that page.</p>
    <p>
      <v-btn to="/" variant="text">Home</v-btn>
      <v-btn to="/projects" variant="text">Projects</v-btn>
      <v-btn to="/blog" variant="text">Blog</v-btn>
    </p>
  </SimplePage>
</template>
