import { createRelay } from '@embededitor/relay';

// Embed Editor's agent link relay on Node. Set its three settings (README.md), then deploy
const relay = createRelay({
	// what your backend sends as `Authorization: Bearer <secret>` to make a link; null, no backend makes one
	agentSessionSecret: null,
	// the pages whose editor makes its own link: your editor's origin, as the address bar shows it
	allowedOrigins: ['https://shop.example.com'],
	// the address the links name, your relay's public HTTPS address; null, the one each request came in on
	publicOrigin: null
});

// the port your host gives the app (Render and Railway set PORT), 8788 on your own machine or with PORT empty
relay.listen(Number(process.env.PORT || 8788));
