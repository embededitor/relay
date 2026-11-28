// A text the relay reads as JSON, from a request's body or the editor's socket, where text that isn't JSON is no message

// the text's JSON, or null for text that isn't
const parse = (text: string) => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

export default { parse };
