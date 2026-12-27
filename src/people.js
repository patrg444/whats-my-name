// Curated real-world portraits from Wikimedia Commons (CC0 / CC BY / CC BY-SA) and the Library of Congress (Public Domain).
// Credits and source links contain the subject's name, so the server sends `credit` only after a guess is submitted.
// `gender` stays on the server: it only decides whether an estimate suggests women's or men's names.
const card = (id, name, gender, alsoRight, looks, by, sourceUrl, license, licenseUrl, daily = true) => ({
  id,
  cleared: true,
  gender,                                                  // 'f' or 'm': whose names an estimate may suggest for this face
  daily,                                                   // the oldest photos only come up after the daily round
  name,
  alsoRight,
  face: `/faces/${id}.jpg`,
  alt: `Portrait of someone ${looks}`,
  width: 800,
  height: 1000,
  credit: { by, sourceUrl, license, licenseUrl, edits: 'cropped' }
});

const LOC_RIGHTS = 'https://guides.loc.gov/p-and-p-rights-and-restrictions/rights#072_fsac.html';

export const madeUp = {
  sample: false,
  people: [
    card('c01', 'Jonathan', 'm', ['Jon', 'John', 'Johnny', 'Johnathan', 'Jonathon'], 'with short greying hair, glasses and a dark coat outdoors', 'IWIECZ, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Professor_Jonathan_Hill.jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c02', 'Hazel', 'f', [], 'with tied-back blonde hair, dark rectangular glasses and a black scarf', 'Victuallers, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Hazel_Hall_of_Edinburgh_Napier.jpeg', 'CC BY-SA 3.0', 'https://creativecommons.org/licenses/by-sa/3.0/'),
    card('c03', 'Emma', 'f', [], 'with short silver-grey hair and a patterned blue-and-white top against a stone wall', 'Melissa Highton, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Emma_Hart.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c07', 'Bernard', 'm', ['Bernie'], 'smiling warmly indoors in a dark jacket', 'Simon Dumas, Productions Rhizome, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Bernard_Anton,_%C3%A9crivain.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c08', 'Olga', 'f', [], 'smiling indoors with dark hair and warm lighting', 'Simon Dumas, Productions Rhizome, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Olga_Duhamel-Noyer.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c09', 'Mark', 'm', ['Marc'], 'in casual indoor lighting looking toward the camera', 'Nicc99, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:MarkFortier.jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c10', 'Linda', 'f', ['Lynda'], 'smiling warmly in natural light', 'Elisandrecar, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Linda_Cyrenne,_artiste.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c11', 'Deborah', 'f', ['Debra', 'Deb', 'Debbie'], 'smiling in formal attire', 'Nnds1996, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Dr._Deborah_J._Cook.jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c12', 'Simon', 'm', [], 'outdoors in casual clothes with a relaxed smile', 'Batterbu, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Simon_Batterbury.jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c13', 'Tom', 'm', ['Thomas', 'Tommy'], 'looking directly at the camera in natural daylight', 'Voksy at English Wikipedia, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Photograph_of_Tom_Kapitany_(cropped).jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c14', 'Melanie', 'f', ['Mel'], 'smiling brightly against a soft indoor backdrop', 'Rike McLernon, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:MelanieJohnston-Hollitt_Trailblazers.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c19', 'Roger', 'm', ['Rodger'], 'in a collared shirt and jacket indoors', 'Royal Society Te Aparangi, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Roger_Lins_Royal_Society_Auckland_2023_(cropped).jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c20', 'Lynn', 'f', ['Lynne', 'Lyn'], 'smiling in formal dress indoors', 'New Zealand Government, Office of the Governor-General, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Lynn_Gilbert-Smith_QSM_(cropped).jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c21', 'Michele', 'f', ['Michelle'], 'with a warm smile in formal attire', 'Office of the Governor-General of New Zealand, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Michele_Hine_in_2021_(cropped).jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c22', 'Nigel', 'm', [], 'looking toward the camera in smart attire', 'New Zealand Government, Office of the Governor-General, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Nigel_Borell_MNZM_(cropped).jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c23', 'Susan', 'f', ['Sue', 'Susie', 'Suzy'], 'smiling warmly in formal dress', 'New Zealand Government, Office of the Governor-General, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Susan_Battye_ONZM_(cropped).jpg', 'CC0', 'https://creativecommons.org/publicdomain/zero/1.0/'),
    card('c24', 'Eleanor', 'f', ['Ellie', 'Nora', 'Nell'], 'smiling indoors in bright lighting', 'New Zealand Government, Office of the Governor-General, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Eleanor_Doig_QSM_(cropped).jpg', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
    card('c28', 'Ivan', 'm', ['Vanya'], 'looking directly at the camera against a light background', 'Vlad 0133, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Ivan_Bassov.jpg', 'CC0', 'https://creativecommons.org/publicdomain/zero/1.0/'),
    card('c30', 'Elaine', 'f', [], 'smiling in a studio portrait', 'Scottkmd, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Dr._Elaine_Wyllie_2019.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c31', 'Christopher', 'm', ['Chris', 'Topher'], 'smiling in glasses and a collared shirt', 'Cnmirose, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Christopher_Rose2017.jpg', 'CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/'),
    card('c32', 'Rodney', 'm', ['Rod'], 'smiling in a suit and tie', 'Virginia Department of Education, Wikimedia Commons', 'https://commons.wikimedia.org/wiki/File:Rodney_Robinson,_2019_Virginia_Teacher_of_the_Year_(cropped).jpg', 'CC BY 2.0', 'https://creativecommons.org/licenses/by/2.0/'),
    card('c37', 'Roy', 'm', [], 'in vintage workwear photographed in natural light', 'Jack Delano, Library of Congress, LC-DIG-fsac-1a34674', 'https://www.loc.gov/item/2017878059/', 'Public domain', LOC_RIGHTS, false),
    card('c38', 'Dorothy', 'f', ['Dot', 'Dottie'], 'in vintage 1940s work attire looking at the camera', 'Jack Delano, Library of Congress, LC-DIG-fsac-1a34798', 'https://www.loc.gov/item/2017878355/', 'Public domain', LOC_RIGHTS, false),
    card('c39', 'Marcella', 'f', [], 'in a vintage color portrait indoors', 'Jack Delano, Library of Congress, LC-DIG-fsac-1a34801', 'https://www.loc.gov/item/2017878358/', 'Public domain', LOC_RIGHTS, false),
    card('c40', 'Irene', 'f', [], 'in a vintage 1940s color portrait', 'Jack Delano, Library of Congress, LC-DIG-fsac-1a34800', 'https://www.loc.gov/item/2017878357/', 'Public domain', LOC_RIGHTS, false),
    card('c41', 'Lorena', 'f', [], 'at work in a vintage 1940s color photograph', 'Howard R. Hollem, Library of Congress, LC-DIG-fsac-1a34877', 'https://www.loc.gov/item/2017878239/', 'Public domain', LOC_RIGHTS, false),
    card('c43', 'John', 'm', ['Jon', 'Johnny', 'Jack'], 'in vintage work clothes outdoors', 'Jack Delano, Library of Congress, LC-DIG-fsac-1a34595', 'https://www.loc.gov/item/2017877980/', 'Public domain', LOC_RIGHTS, false),
    card('c44', 'Daniel', 'm', ['Dan', 'Danny'], 'in a vintage color portrait', 'Jack Delano, Library of Congress, LC-DIG-fsac-1a34792', 'https://www.loc.gov/item/2017878175/', 'Public domain', LOC_RIGHTS, false),
    card('c46', 'Les', 'm', ['Leslie', 'Lester'], 'outdoors in a vintage 1940s color portrait', 'Russell Lee, Library of Congress, LC-DIG-fsac-1a34118', 'https://www.loc.gov/item/2017877706/', 'Public domain', LOC_RIGHTS, false)
  ]
};
