// Metadata for the site's fixed pages. main.js uses it for the browser tab and share tags, and the build
// (scripts/agent-files.js) uses it for the prerendered pages, llms.txt and the sitemap.
// `view` names a file in views/ whose text is copied into the prerendered page; `data: true` also copies the
// readable strings from the data arrays in its script block. Pages showing contact details have no `view`.
export default {
  "/": {
    title: "Charlie Bushman - Portfolio",
    description:
      "Portfolio for Charlie Bushman showcasing resume, projects and technical blog posts.",
  },
  "/about": {
    title: "About - Charlie Bushman",
    description: "Career timeline and background of Charlie Bushman.",
    view: "About",
    data: true,
  },
  "/blog": {
    title: "Blog - Charlie Bushman",
    description: "Technical articles on software engineering, DevOps and more.",
  },
  "/certifications": {
    title: "Certifications - Charlie Bushman",
    description:
      "AWS and other professional certifications earned by Charlie Bushman.",
    view: "Certifications",
    data: true,
  },
  "/education": {
    title: "Education - Charlie Bushman",
    description: "Education: Carleton College and Marblehead High School.",
  },
  "/privacy": {
    title: "Privacy Policy - Charlie Bushman",
    description: "How charliebushman.com handles your data.",
    view: "Privacy",
  },
  "/terms-of-service": {
    title: "Terms of Service - Charlie Bushman",
    description: "Terms of service for charliebushman.com.",
    view: "TermsOfService",
  },
  "/favorite-number": {
    title: "Favorite Number - Charlie Bushman",
    description: "Charlie Bushman's favorite number.",
  },
  "/music": {
    title: "Music - Charlie Bushman",
    description: "Music and playlists from Charlie Bushman.",
  },
  "/past-work": {
    title: "Past Work - Charlie Bushman",
    description: "Internships and earlier employment of Charlie Bushman.",
    view: "PastWork",
    data: true,
  },
  "/pcmp": {
    title: "PCMP - Charlie Bushman",
    description:
      "Developer in Statistical Metagenomics at the Penn-CHOP Microbiome Program.",
    view: "PCMP",
  },
  "/whoop": {
    title: "Work - Charlie Bushman",
    description: "Software Engineer on the HAX team at WHOOP.",
    view: "WHOOP",
  },
  "/projects": {
    title: "Projects - Charlie Bushman",
    description: "Explore projects designed and built by Charlie Bushman.",
  },
  "/resume": {
    title: "Resume - Charlie Bushman",
    description: "Download the resume of Charlie Bushman.",
  },
  "/sports": {
    title: "Sports - Charlie Bushman",
    description: "Ultimate frisbee and other sports.",
    view: "Sports",
  },
};
