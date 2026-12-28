# DSH custom market index

Add this market directory URL in DSH's "Add index source": **https://kingcharleslzy-ai.github.io/dsh-purge/index.json**

After enabling DSH "Plugins → Experimental plugins → More → Custom plugin market", paste that address under "Discover → Add index source". "Install source" is a separate field used to download npm dependencies and usually keeps the existing setting. Older hosts without this feature can still install via GitHub Release.

The index follows official format 1 and lists stable releases of Purge (from 1.6.5), DSH-Spicy and Breeze Voice; source installs are pinned to a full Git commit, not a moving branch. The release workflow generates and deploys GitHub Pages after success; there is no need to edit the index by hand.

Each entry declares its verified host version range and makes no claim about other hosts. Market listing does not imply official DeepSeek endorsement and does not apply host patches automatically.

Community catalog inclusion and self-hosted sources are different things: users add self-hosted sources themselves, while community catalog entries must be submitted and approved by the maintainer.

Official specification: https://deepseek-harness.github.io/deepseek-harness/en/guide/plugin-market

After releasing a new Breeze Voice version, record the release package's precompiled Git snapshot commit, publication time and host compatibility range in `market/breeze-voice.json`, then deploy the index after verification.
