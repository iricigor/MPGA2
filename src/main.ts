const loginButtons =
  document.querySelectorAll<HTMLButtonElement>("[data-login-provider]");

loginButtons.forEach((button) => {
  button.addEventListener("click", (event) => {
    event.preventDefault();
  });
});
