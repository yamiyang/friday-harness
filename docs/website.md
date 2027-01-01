# Friday website

[Handbook](README.md) / [Live site](https://yamiyang.github.io/friday-harness/) / [Muser build guide](../scripts/site/README.md)

The site presents Harness, Being and Chat in English and Chinese. It runs from static files and uses local examples without a model, workspace or user profile.

Edit the three installation recipes in [projects.json](../scripts/site/projects.json). Each product has a source build and separate copy actions for the two npm names. Offer one installation at a time. Use `@next` for prereleases. Check that both public names have a stable version before recommending untagged installs. The [release guide](releasing.md) describes the publishing workflow.

Rebuild `website/app.js` from the pinned Muser checkout and commit the generated file alongside the sources. Run `node --test tests/site.mjs` and the browser suite in the build guide. The Pages workflow tests the site under a subpath and deploys the verified static directory on main.
