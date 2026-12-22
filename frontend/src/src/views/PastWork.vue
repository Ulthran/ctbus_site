<script setup>
import Hero from "../components/Hero.vue";

const workCards = [
  {
    id: "pcmp",
    title: "Developer in Statistical Metagenomics at PCMP",
    body: "For four years I served as the software engineer for the Penn-CHOP Microbiome Program, a joint effort between the Perelman School of Medicine at UPenn and Children's Hospital of Philadelphia. I established development standards, led open source projects, and built internal services ranging from preprocessing automation to AI-enabled web apps.",
    img: `ASSETS_BASE_URL/images/chop_logo.png`,
    link: "/pcmp",
  },
  {
    id: "nightly",
    title: "Lead Developer for Nightly",
    body: "In college a friend pitched a party planning app for a startup competition. I built a prototype with React Native and AWS Amplify and later helped refine the web and mobile apps alongside a small team before joining the PCMP.",
    img: `ASSETS_BASE_URL/images/latenite_logo.png`,
    link: `ASSETS_BASE_URL/slides/latenite_slides.pptx`,
  },
  {
    id: "hpe",
    title: "HPE Software Internship",
    body: "I worked with the GreenLake team on a large scale data migration pipeline, learning Scrum and tackling challenges around flexible data ingestion and processing.",
    img: `ASSETS_BASE_URL/images/hpe_greenlake.png`,
    link: "https://hpe.com/us/en/greenlake.html",
  },
  {
    id: "owl-labs",
    title: "Owl Labs Software Internship",
    body: "At Owl Labs I created a unit testing framework for their Meeting Owl firmware and later built internal inventory tools.",
    img: `ASSETS_BASE_URL/images/owllabs.png`,
    link: "https://owllabs.com",
  },
  {
    id: "hepatochem",
    title: "HepatoChem Software Internship",
    body: "During high school I built an MS Access database and interface to manage inventory for HepatoChem's biomimetic screening kits.",
    img: `ASSETS_BASE_URL/images/hepatochem.png`,
    link: "https://hepatochem.com",
  },
];
</script>

<template>
  <Hero title="My Previous Employment" />
  <v-container>
    <v-row justify="center">
      <v-col cols="12" md="8" v-for="(card, i) in workCards" :key="card.title">
        <v-card
          :id="card.id"
          class="ma-4"
          :href="card.link.startsWith('/') ? undefined : card.link"
          :to="card.link.startsWith('/') ? card.link : undefined"
          :target="card.link.startsWith('/') ? undefined : '_blank'"
          :rel="card.link.startsWith('/') ? undefined : 'noopener noreferrer'"
        >
          <v-row no-gutters>
            <v-col cols="12" md="4">
              <v-img
                :src="card.img"
                :alt="card.title"
                height="160"
                contain
                loading="lazy"
              />
            </v-col>
            <v-col cols="12" md="8">
              <v-card-title>{{ card.title }}</v-card-title>
              <v-card-text v-html="card.body"></v-card-text>
            </v-col>
          </v-row>
        </v-card>
      </v-col>
    </v-row>
  </v-container>
</template>
