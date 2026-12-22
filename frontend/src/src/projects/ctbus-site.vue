<script setup>
import ProjectHero from "../components/ProjectHero.vue";
const projects = window.projects;

const info = projects["ctbus-site"];

const badges = [
  {
    href: "https://github.com/Ulthran/ctbus_site/actions/workflows/frontend.yml",
    src: "https://github.com/Ulthran/ctbus_site/actions/workflows/frontend.yml/badge.svg",
    alt: "CI/CD",
  },
  {
    href: "https://app.codacy.com/gh/Ulthran/ctbus_site/dashboard?utm_source=gh&utm_medium=referral&utm_content=&utm_campaign=Badge_grade",
    src: "https://app.codacy.com/project/badge/Grade/07edb64af1c544439190dff82571e7a5",
    alt: "Codacy",
  },
  {
    href: "https://snyk.io/test/github/Ulthran/ctbus_site",
    src: "https://snyk.io/test/github/Ulthran/ctbus_site/badge.svg",
    alt: "Snyk",
  },
];
</script>

<template>
  <ProjectHero
    :title="info.title"
    :subtitle="info.subtitle"
    :tags="info.tags"
    :img="`ASSETS_BASE_URL/images/${info.image}`"
  />
  <v-container>
    <v-card class="mb-4">
      <v-card-title>Overview</v-card-title>
      <v-card-text>
        It's my website! I've spent a lot of time working on this, evolving it
        into the thing you see now. Not all of it is pretty, there are ideas and
        remnants of ideas floating around places. But I'm proud of it and I like
        working on it. Hopefully you like it and find what you came here looking
        for. :)
      </v-card-text>
    </v-card>

    <v-card class="mb-4">
      <v-card-title>Dev</v-card-title>
      <v-card-text>
        A Vue site deployed through AWS S3 and CloudFront using Terraform for
        infrastructure management. It began as a PHP-based site using Laravel
        and running on an EC2 instance. From there it progressed to being a
        collection of statically sourced HTML pages from an S3 bucket. The next
        step was making it dynamic and "serverless" with Flask, stylized with
        Tailwind CSS, and Zappa. And then to it's current, properly serverless
        incarnation. There are absolutely no fun easter-eggs so don't bother
        looking.
      </v-card-text>
      <v-card-text>
        Today it is a small set of independently deployed services: this Vue
        frontend, a static assets bucket, a games site, the Jupyter-style
        notebook site, a Google sign-in service that gates private apps, and a
        small Lambda that lists my monthly playlists. Each is defined in
        Terraform and deployed from GitHub Actions through short-lived OIDC
        credentials, so there are no long-lived AWS keys in the repository.
      </v-card-text>
      <v-card-text>
        <v-row class="my-2" justify="center">
          <v-col cols="auto" v-for="badge in badges" :key="badge.href">
            <a :href="badge.href" target="_blank" rel="noopener noreferrer">
              <v-img
                :src="badge.src"
                :alt="badge.alt"
                loading="lazy"
                height="24"
                contain
              />
            </a>
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>

    <v-card>
      <v-card-title>Links</v-card-title>
      <v-card-text>
        <v-row>
          <v-col cols="auto">
            <a
              href="https://charliebushman.com"
              target="_blank"
              rel="noopener noreferrer"
              title="charliebushman.com"
            >
              <v-btn variant="text" icon>
                <i class="fas fa-globe"></i>
              </v-btn>
            </a>
          </v-col>
          <v-col cols="auto">
            <a
              href="https://github.com/Ulthran/ctbus_site"
              target="_blank"
              rel="noopener noreferrer"
              title="GitHub Repo"
            >
              <v-btn variant="text" icon>
                <i class="fab fa-github"></i>
              </v-btn>
            </a>
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>
  </v-container>
</template>
