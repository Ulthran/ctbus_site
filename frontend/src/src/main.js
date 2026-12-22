/* global Vue, VueRouter, Vuetify */
const options = {
  moduleCache: {
    vue: Vue,
    "vue-router": VueRouter,
  },
  async getFile(url) {
    const res = await fetch(url);
    if (!res.ok)
      throw Object.assign(new Error(res.statusText + " " + url), { res });
    return {
      getContentData: (asBinary) => (asBinary ? res.arrayBuffer() : res.text()),
    };
  },
  addStyle(textContent) {
    const style = Object.assign(document.createElement("style"), {
      textContent,
    });
    const ref = document.head.getElementsByTagName("style")[0] || null;
    document.head.insertBefore(style, ref);
  },
};
window.loaderOptions = options;
// use absolute paths so navigation from nested routes works correctly
const basePath = "/src";
window.basePath = basePath;
window.componentsPath = `${basePath}/components`;
window.viewsPath = `${basePath}/views`;
window.postsPath = `${basePath}/posts`;
window.projectsPath = `${basePath}/projects`;
window.dataPath = `${basePath}/data`;

(async () => {
  const [App] = await Promise.all([
    window["vue3-sfc-loader"].loadModule(`${basePath}/App.vue`, options),
  ]);

  const router = VueRouter.createRouter({
    history: VueRouter.createWebHistory(),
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
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Home.vue`,
            options
          ),
        meta: {
          title: "Charlie Bushman - Portfolio",
          description:
            "Portfolio for Charlie Bushman showcasing resume, projects and technical blog posts.",
        },
      },
      {
        path: "/about",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/About.vue`,
            options
          ),
        meta: { title: "About - Charlie Bushman" },
      },
      {
        path: "/blog",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/BlogList.vue`,
            options
          ),
        meta: {
          title: "Blog - Charlie Bushman",
          description:
            "Technical articles on software engineering, DevOps and more.",
        },
      },
      {
        path: "/blog/:slug",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/BlogPost.vue`,
            options
          ),
        meta: { title: "Blog Post - Charlie Bushman" },
      },
      {
        path: "/certifications",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Certifications.vue`,
            options
          ),
        meta: { title: "Certifications - Charlie Bushman" },
      },
      {
        path: "/education",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Education.vue`,
            options
          ),
        meta: { title: "Education - Charlie Bushman" },
      },
      {
        path: "/privacy",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Privacy.vue`,
            options
          ),
        meta: { title: "Privacy Policy - Charlie Bushman" },
      },
      {
        path: "/terms-of-service",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/TermsOfService.vue`,
            options
          ),
        meta: { title: "Terms of Service - Charlie Bushman" },
      },
      {
        path: "/favorite-number",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/FavoriteNumber.vue`,
            options
          ),
        meta: { title: "Favorite Number - Charlie Bushman" },
      },
      {
        path: "/music",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Music.vue`,
            options
          ),
        meta: { title: "Music - Charlie Bushman" },
      },
      {
        path: "/past-work",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/PastWork.vue`,
            options
          ),
        meta: { title: "Past Work - Charlie Bushman" },
      },
      {
        path: "/pcmp",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/PCMP.vue`,
            options
          ),
        meta: { title: "PCMP - Charlie Bushman" },
      },
      {
        path: "/whoop",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/WHOOP.vue`,
            options
          ),
        meta: { title: "Work - Charlie Bushman" },
      },
      {
        path: "/projects",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/ProjectsList.vue`,
            options
          ),
        meta: {
          title: "Projects - Charlie Bushman",
          description:
            "Explore projects designed and built by Charlie Bushman.",
        },
      },
      {
        path: "/projects/:slug",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/ProjectDetail.vue`,
            options
          ),
        meta: { title: "Project Details - Charlie Bushman" },
      },
      {
        path: "/resume",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Resume.vue`,
            options
          ),
        meta: {
          title: "Resume - Charlie Bushman",
          description: "Download the resume of Charlie Bushman.",
        },
      },
      {
        path: "/sports",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Sports.vue`,
            options
          ),
        meta: { title: "Sports - Charlie Bushman" },
      },
      {
        path: "/jupyter",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/Jupyter.vue`,
            options
          ),
        meta: { title: "Jupyter - Charlie Bushman" },
      },
      {
        path: "/session",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/SessionInfo.vue`,
            options
          ),
        meta: { title: "Session Data - Charlie Bushman" },
      },
      {
        path: "/:pathMatch(.*)*",
        component: () =>
          window["vue3-sfc-loader"].loadModule(
            `${window.viewsPath}/NotFound.vue`,
            options
          ),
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

  const vuetify = Vuetify.createVuetify({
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

  Vue.createApp(App).use(router).use(vuetify).mount("#app");
})();
