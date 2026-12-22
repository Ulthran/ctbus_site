<template>
  <!-- eslint-disable i18next/no-literal-string -->
  <v-app>
    <a class="skip-link" href="#main-content" @click.prevent="focusMain"
      >Skip to content</a
    >
    <v-app-bar class="px-2 px-sm-6" color="secondary" dark app>
      <v-app-bar-nav-icon
        aria-label="Open navigation menu"
        @click="drawer = !drawer"
      ></v-app-bar-nav-icon>
      <v-toolbar-title class="ml-0 pl-0">
        <v-btn to="/" icon variant="text" aria-label="Home">
          <v-icon icon="fas fa-home" aria-hidden="true"></v-icon>
        </v-btn>
      </v-toolbar-title>
      <v-spacer></v-spacer>
      <v-btn
        href="ASSETS_BASE_URL/documents/resume.pdf"
        icon
        variant="text"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Resume (PDF, opens in a new tab)"
      >
        <v-icon icon="fas fa-file-alt" aria-hidden="true"></v-icon>
      </v-btn>
      <v-btn
        href="https://github.com/Ulthran"
        icon
        variant="text"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="GitHub (opens in a new tab)"
      >
        <v-icon icon="fab fa-github" aria-hidden="true"></v-icon>
      </v-btn>
      <v-btn
        href="https://www.linkedin.com/in/charlie-bushman-8b0b59128/"
        icon
        variant="text"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="LinkedIn (opens in a new tab)"
      >
        <v-icon icon="fab fa-linkedin" aria-hidden="true"></v-icon>
      </v-btn>
    </v-app-bar>
    <v-navigation-drawer
      v-model="drawer"
      temporary
      aria-label="Site navigation"
    >
      <v-list nav>
        <v-list-item
          v-for="link in navLinks"
          :key="link.to"
          :to="link.to"
          :prepend-icon="link.icon"
          :title="link.label"
          @click="drawer = false"
        ></v-list-item>
      </v-list>
    </v-navigation-drawer>
    <v-main
      id="main-content"
      ref="main"
      tabindex="-1"
      class="pa-4 pa-sm-8 pa-md-15"
    >
      <v-alert
        v-if="env !== 'main'"
        type="warning"
        variant="tonal"
        class="text-center m-0"
      >
        This is a dev deployment ({{ env }})
      </v-alert>
      <router-view></router-view>
    </v-main>
    <v-footer color="grey-lighten-3" class="text-center py-2">
      <v-container class="py-0">
        <p>Always Learning. Always Building.</p>
        <p>&copy; {{ year }} Charlie Bushman. All rights reserved.</p>
        <p>
          <router-link to="/privacy" class="footer-link"
            >Privacy Policy</router-link
          >
          &middot;
          <router-link to="/terms-of-service" class="footer-link"
            >Terms of Service</router-link
          >
          &middot;
          <a
            class="footer-link"
            href="https://github.com/Ulthran/ctbus_site"
            target="_blank"
            rel="noopener noreferrer"
            >Source on GitHub<span class="sr-only">
              (opens in a new tab)</span
            ></a
          >
        </p>
      </v-container>
    </v-footer>
  </v-app>
</template>

<script>
export default {
  name: "App",
  data() {
    return {
      env: window.__SITE__?.env,
      year: new Date().getFullYear(),
      drawer: false,
      navLinks: [
        { to: "/", label: "Home", icon: "fas fa-home" },
        { to: "/about", label: "About", icon: "fas fa-user" },
        { to: "/whoop", label: "Work", icon: "fas fa-briefcase" },
        { to: "/projects", label: "Projects", icon: "fas fa-project-diagram" },
        { to: "/blog", label: "Blog", icon: "fas fa-code" },
        { to: "/certifications", label: "Certs", icon: "fas fa-certificate" },
        { to: "/education", label: "Education", icon: "fas fa-graduation-cap" },
        { to: "/past-work", label: "Past Work", icon: "fas fa-history" },
        { to: "/resume", label: "Resume", icon: "fas fa-file-alt" },
        { to: "/music", label: "Music", icon: "fas fa-music" },
        { to: "/sports", label: "Sports", icon: "fas fa-futbol" },
        { to: "/jupyter", label: "Chaos", icon: "fas fa-hexagon-nodes" },
      ],
    };
  },
  methods: {
    focusMain() {
      const el = document.getElementById("main-content");
      if (el) el.focus();
    },
  },
};
</script>

<style>
.skip-link {
  position: absolute;
  left: -9999px;
  top: 8px;
  z-index: 3000;
  background: #fff;
  color: #0b57d0;
  padding: 8px 12px;
  border-radius: 4px;
}
.skip-link:focus {
  left: 8px;
}
.footer-link {
  color: #0b57d0;
  text-decoration: underline;
}
.footer-link:hover,
.footer-link:focus {
  color: #08387f;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
