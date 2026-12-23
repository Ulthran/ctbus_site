import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import { createVuetify } from "vuetify";
import "vuetify/styles";
import "./vuetify-compat.css";
import "./globals.js";
import App from "./App.vue";

// A deploy replaces the hashed chunks, so a tab opened before it can fail to load a route:
// reload once to pick up the new build instead of leaving a blank page.
window.addEventListener("vite:preloadError", () => {
  if (!sessionStorage.getItem("chunk-reload")) {
    sessionStorage.setItem("chunk-reload", "1");
    window.location.reload();
  }
});
window.addEventListener("pageshow", () =>
  sessionStorage.removeItem("chunk-reload")
);

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from, saved) {
    if (saved) return saved;
    if (to.hash) {
      // Views load lazily, so give the target a moment to render before scrolling.
      return new Promise((resolve) =>
        setTimeout(
          () => resolve({ el: to.hash, top: 16, behavior: "smooth" }),
          300
        )
      );
    }
    return { top: 0 };
  },
  routes: [
    {
      path: "/",
      component: () => import("./views/Home.vue"),
      meta: {
        title: "Charlie Bushman - Portfolio",
        description:
          "Portfolio for Charlie Bushman showcasing resume, projects and technical blog posts.",
      },
    },
    {
      path: "/about",
      component: () => import("./views/About.vue"),
      meta: { title: "About - Charlie Bushman" },
    },
    {
      path: "/blog",
      component: () => import("./views/BlogList.vue"),
      meta: {
        title: "Blog - Charlie Bushman",
        description:
          "Technical articles on software engineering, DevOps and more.",
      },
    },
    {
      path: "/blog/:slug",
      component: () => import("./views/BlogPost.vue"),
      meta: { title: "Blog Post - Charlie Bushman" },
    },
    {
      path: "/certifications",
      component: () => import("./views/Certifications.vue"),
      meta: { title: "Certifications - Charlie Bushman" },
    },
    {
      path: "/education",
      component: () => import("./views/Education.vue"),
      meta: { title: "Education - Charlie Bushman" },
    },
    {
      path: "/privacy",
      component: () => import("./views/Privacy.vue"),
      meta: { title: "Privacy Policy - Charlie Bushman" },
    },
    {
      path: "/terms-of-service",
      component: () => import("./views/TermsOfService.vue"),
      meta: { title: "Terms of Service - Charlie Bushman" },
    },
    {
      path: "/favorite-number",
      component: () => import("./views/FavoriteNumber.vue"),
      meta: { title: "Favorite Number - Charlie Bushman" },
    },
    {
      path: "/music",
      component: () => import("./views/Music.vue"),
      meta: { title: "Music - Charlie Bushman" },
    },
    {
      path: "/past-work",
      component: () => import("./views/PastWork.vue"),
      meta: { title: "Past Work - Charlie Bushman" },
    },
    {
      path: "/pcmp",
      component: () => import("./views/PCMP.vue"),
      meta: { title: "PCMP - Charlie Bushman" },
    },
    {
      path: "/whoop",
      component: () => import("./views/WHOOP.vue"),
      meta: { title: "Work - Charlie Bushman" },
    },
    {
      path: "/projects",
      component: () => import("./views/ProjectsList.vue"),
      meta: {
        title: "Projects - Charlie Bushman",
        description: "Explore projects designed and built by Charlie Bushman.",
      },
    },
    {
      path: "/projects/:slug",
      component: () => import("./views/ProjectDetail.vue"),
      meta: { title: "Project Details - Charlie Bushman" },
    },
    {
      path: "/resume",
      component: () => import("./views/Resume.vue"),
      meta: {
        title: "Resume - Charlie Bushman",
        description: "Download the resume of Charlie Bushman.",
      },
    },
    {
      path: "/sports",
      component: () => import("./views/Sports.vue"),
      meta: { title: "Sports - Charlie Bushman" },
    },
    {
      path: "/jupyter",
      component: () => import("./views/Jupyter.vue"),
      meta: { title: "Jupyter - Charlie Bushman" },
    },
    {
      path: "/session",
      component: () => import("./views/SessionInfo.vue"),
      meta: { title: "Session Data - Charlie Bushman" },
    },
    {
      path: "/:pathMatch(.*)*",
      component: () => import("./views/NotFound.vue"),
      meta: { title: "Not Found - Charlie Bushman" },
    },
  ],
});

router.afterEach((to) => {
  const defaultTitle = "Charlie Bushman - Portfolio";
  const defaultDescription =
    "Portfolio for Charlie Bushman showcasing resume, projects and technical blog posts.";
  document.title = to.meta.title || defaultTitle;
  const desc = to.meta.description || defaultDescription;
  let meta = document.querySelector("meta[name='description']");
  if (meta) {
    meta.setAttribute("content", desc);
  } else {
    meta = document.createElement("meta");
    meta.name = "description";
    meta.content = desc;
    document.head.appendChild(meta);
  }

  const defaultImage = "ASSETS_BASE_URL/favicon.ico";
  let ogTitle = to.meta.ogTitle || document.title;
  let ogDescription = to.meta.ogDescription || desc;
  let ogImage = to.meta.ogImage || defaultImage;

  if (to.path.startsWith("/blog/") && window.posts) {
    const slug = to.params.slug;
    const post = window.posts[slug];
    if (post) {
      ogTitle = `${post.title} - Charlie Bushman`;
      ogDescription = post.subtitle;
      ogImage = `ASSETS_BASE_URL/images/blog/${slug.replace(/-/g, "_")}.png`;
    }
  }

  if (to.path.startsWith("/projects/") && window.projects) {
    const slug = to.params.slug;
    const project = window.projects[slug];
    if (project) {
      ogTitle = `${project.title} - Charlie Bushman`;
      ogDescription = project.subtitle;
      ogImage = `ASSETS_BASE_URL/images/${project.image}`;
    }
  }

  function setPropertyMeta(property, content) {
    let tag = document.querySelector(`meta[property='${property}']`);
    if (tag) {
      tag.setAttribute("content", content);
    } else {
      tag = document.createElement("meta");
      tag.setAttribute("property", property);
      tag.setAttribute("content", content);
      document.head.appendChild(tag);
    }
  }

  setPropertyMeta("og:title", ogTitle);
  setPropertyMeta("og:description", ogDescription);
  setPropertyMeta("og:url", window.location.href);
  setPropertyMeta("og:image", ogImage);
});

const vuetify = createVuetify({
  // Vuetify's built-in controls (nav icon, alerts, expanders, ...) default to Material Design Icons,
  // which this site does not load; map them to Font Awesome, which it does.
  icons: {
    aliases: {
      menu: "fas fa-bars",
      close: "fas fa-xmark",
      cancel: "fas fa-circle-xmark",
      delete: "fas fa-circle-xmark",
      clear: "fas fa-circle-xmark",
      success: "fas fa-circle-check",
      info: "fas fa-circle-info",
      warning: "fas fa-triangle-exclamation",
      error: "fas fa-circle-exclamation",
      prev: "fas fa-chevron-left",
      next: "fas fa-chevron-right",
      first: "fas fa-angles-left",
      last: "fas fa-angles-right",
      expand: "fas fa-chevron-down",
      collapse: "fas fa-chevron-up",
      dropdown: "fas fa-caret-down",
      subgroup: "fas fa-caret-down",
      complete: "fas fa-check",
      sortAsc: "fas fa-arrow-up",
      sortDesc: "fas fa-arrow-down",
    },
  },
  /*theme: {
        defaultTheme: 'dark',
        themes: {
            dark: {
              colors: {
                background: '#000000',
                surface: '#1a1a2e',
                primary: '#89cff0',
                secondary: '#ffb6c1',
              },
            },
        },
      },*/
});

createApp(App).use(router).use(vuetify).mount("#app");
