<script setup>
import SimplePage from "../components/SimplePage.vue";
</script>

<template>
  <!-- eslint-disable i18next/no-literal-string -->
  <SimplePage title="Privacy Policy">
    <div class="text-left mx-auto" style="max-width: 42rem">
      <p><em>Last updated: December 2026</em></p>

      <p>
        This site is a personal project run by Charlie Bushman. The public pages
        (charliebushman.com) collect nothing about you beyond standard web
        server logs. This policy mainly covers the private, invitation-only apps
        on subdomains of charliebushman.com that use "Sign in with Google".
      </p>

      <h3 class="mt-4">What is collected</h3>
      <p>
        When you sign in with Google, the sign-in service receives your email
        address and whether Google has verified it. It does not request or
        receive your name, contacts, files, or any other Google data.
      </p>

      <h3 class="mt-4">How it is used</h3>
      <p>
        Your email address is used only to check whether you have been given
        access to a particular app. A list of invited email addresses is stored
        in Amazon Web Services (AWS). Basic request logs (time, IP address,
        path) are kept in AWS for up to 90 days for security and debugging.
      </p>

      <h3 class="mt-4">Cookies</h3>
      <p>
        Signing in sets cookies that keep you signed in: one for the sign-in
        service (up to 14 days) and one per app you open (up to 8 hours). They
        are used only for authentication, not for tracking or advertising.
      </p>

      <h3 class="mt-4">Sharing</h3>
      <p>
        Your information is not sold or shared with anyone. It is processed by
        Google (to sign you in) and AWS (to host the service).
      </p>

      <h3 class="mt-4">Your choices</h3>
      <p>
        You can sign out at any time, and you can ask to be removed from the
        access list or have your information deleted by emailing
        ctbushman@gmail.com.
      </p>
    </div>
  </SimplePage>
</template>
