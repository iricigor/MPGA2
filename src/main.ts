const greeting: string = "Hello, World!";

const heading = document.querySelector<HTMLHeadingElement>("#greeting");

if (heading) {
  heading.textContent = greeting;
}

console.log(greeting);
