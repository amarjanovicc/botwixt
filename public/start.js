// Runs before the page is drawn: a key after # means a room.
document.documentElement.classList.add('js', location.hash.length > 1 ? 'room' : 'home');
