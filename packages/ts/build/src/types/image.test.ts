import { expect, it } from "vitest";
import { areImages, imageFile, imageName } from "./image.ts";

it("names an image's file after it, and reads the name back", () => {
  expect(imageFile("factory-web")).toBe("factory-web.image");
  expect(imageName("factory-web.image")).toBe("factory-web");
});

it.each([
  "factory-web",
  "Factory.image",
  "-web.image",
  "web-.image",
  "../web.image",
  "a/b.image",
  ".image",
])("refuses %s as an image file", (file) => {
  expect(() => imageName(file)).toThrow(`Invalid image name ${file}`);
});

it("accepts images with slug names, an installable and no name twice", () => {
  expect(areImages([])).toBe(true);
  expect(
    areImages([
      { name: "worker", installable: ".#worker-image" },
      { name: "mailer-2", installable: ".#mailer-image" },
    ]),
  ).toBe(true);
  expect(areImages([{ name: "Worker", installable: ".#worker-image" }])).toBe(
    false,
  );
  expect(areImages([{ name: "worker", installable: "" }])).toBe(false);
  expect(
    areImages([
      { name: "worker", installable: ".#a" },
      { name: "worker", installable: ".#b" },
    ]),
  ).toBe(false);
});
