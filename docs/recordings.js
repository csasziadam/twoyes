// What the page can say aloud: file in voice/<language>, and the sentence that is in it.
// Recorded with ElevenLabs. A changed sentence needs a new recording; test/site.test.ts checks that.
const RECORDED = {
  en: {
    line: {
      greeting: "Hello, this is Two Yes, a line for people working abroad. You are speaking with an AI assistant.",
      menuDefault: "For English, press 1, or just tell me what happened. To speak to a person, press 0.",
      ready: "Okay, we'll speak English. You are speaking with an AI assistant.",
      whatHappened: "Tell me what happened.",
      goOn: "I'm listening. Please go on.",
      emergency: "If anyone is in danger, hang up and call 1 1 2 now. If you can't call, stay with me and tell me where you are.",
      consequenceAuthority: "Before I do that: once your report goes to the labour inspectorate, nobody can take it back.",
      consequenceEmployer: "Before I do that: once your report goes to your employer, nobody can take it back, and they may guess who called.",
      consequenceSms: "Before I do that: once the text message is on your phone, anyone who can open your phone can read it.",
      withName: "Your name will be in it.",
      withoutName: "Your name will not be in it.",
      askConsent: "A person here also has to approve it. Shall I ask them? Yes or no?",
      yesOrNo: "So, shall I ask them to send it? Say yes or no. You can also press 1 for yes, or 2 for no.",
      waitingForPerson: "Thank you. I've asked the person on duty. Please stay on the line.",
      stillWaiting: "I'm still waiting for the person on duty. Nothing has been sent yet.",
      sentAuthority: "The person on duty said yes. Your report has gone to the labour inspectorate.",
      sentEmployer: "The person on duty said yes. Your report has gone to your employer.",
      sentSms: "The person on duty said yes. The text message is on its way.",
      rejected: "The person on duty said no, so nothing was sent. Your report is still saved here.",
      expired: "Nobody on duty answered in time, so nothing was sent. Your report is still saved here.",
      cancelled: "Okay. Nothing was sent.",
      failed: "Something went wrong and it was not sent. Your report is still saved here.",
      callback: "I can't put you through right now, but I've told the person on duty that you want to talk to them. If you are in danger, call 1 1 2.",
      silence: "Are you still there?",
      silenceEnd: "I can't hear you, so I'll hang up now. If you are in danger, call 1 1 2. You can call back at any time.",
      stopped: "A person has stopped this call. If you are in danger, call 1 1 2.",
      timeUp: "We've reached the time limit for one call, so I'll hang up now. If you are in danger, call 1 1 2. You can call back at any time.",
      technical: "Sorry, we have a technical problem. If you are in danger, call 1 1 2. Otherwise, please call again in a few minutes.",
      sayAgain: "Sorry, I didn't get that. Could you say it again?",
      oneMoment: "Okay, one moment.",
      anythingElse: "Is there anything else?",
      goodbye: "Thank you for calling. Take care, and goodbye.",
      askWhere: "Okay. Where is this, and who do you work for?",
      askCountry: "And which country is that in?",
      correct: "Sorry. What should I change?",
      saved: "Good, that's saved. I can send it to the labour inspectorate, send it to your employer, or text you a summary. Or we just keep it here. What would you like?",
      urgent: "Okay, I've passed that on to the person on duty. I'm staying on the line with you.",
      legal: "I can't give legal advice, but I can connect you to a person. Would you like that?",
      privacy: "Only the person on duty and whoever receives it.",
      more: "Okay. What else happened?",
      readBack: "Let me read that back. You said: I haven't been paid for three weeks. It's a warehouse in Venlo, the company is Northfield Packing. In the Netherlands. Is that right?",
      readBackBefore: "Let me read that back. You said:",
      readBackAfter: "Is that right?"
    },
    caller: {
      "caller-what": "I haven't been paid for three weeks.",
      "caller-where": "It's a warehouse in Venlo, the company is Northfield Packing.",
      "caller-country": "In the Netherlands.",
      "caller-yes": "Yes.",
      "caller-to": "Send it to the labour inspectorate, please.",
      "caller-sms": "Text me a summary, please.",
      "caller-no": "No, thank you."
    }
  },
  pl: {
    line: {
      greeting: "Dzień dobry, tu Two Yes, infolinia dla osób pracujących za granicą. To rozmowa z asystentem ej-aj.",
      menuDefault: "Po polsku: proszę nacisnąć 2 albo od razu powiedzieć, co się stało. Rozmowa z człowiekiem: 0.",
      ready: "Dobrze, rozmawiamy po polsku. To rozmowa z asystentem ej-aj.",
      whatHappened: "Co się stało?",
      goOn: "Słucham. Proszę mówić dalej.",
      emergency: "Jeśli komuś grozi niebezpieczeństwo, proszę się rozłączyć i od razu zadzwonić pod 112. Jeśli to niemożliwe, proszę zostać na linii i powiedzieć, gdzie to jest.",
      consequenceAuthority: "Najpierw ważna rzecz: kiedy zgłoszenie trafi do inspekcji pracy, nikt nie będzie mógł go cofnąć.",
      consequenceEmployer: "Najpierw ważna rzecz: kiedy zgłoszenie trafi do pracodawcy, nikt nie będzie mógł go cofnąć, a pracodawca może się domyślić, kto dzwonił.",
      consequenceSms: "Najpierw ważna rzecz: kiedy SMS będzie w telefonie, przeczyta go każdy, kto może ten telefon otworzyć.",
      withName: "Będzie w nim imię i nazwisko.",
      withoutName: "Nie będzie w nim imienia ani nazwiska.",
      askConsent: "Musi to też zatwierdzić człowiek na dyżurze. Czy mam zapytać? Tak czy nie?",
      yesOrNo: "To jak, czy mam poprosić o wysłanie? Proszę powiedzieć tak lub nie. Można też nacisnąć 1, czyli tak, albo 2, czyli nie.",
      waitingForPerson: "Dziękuję. Pytanie jest już u osoby na dyżurze. Proszę zostać na linii.",
      stillWaiting: "Nadal czekamy na osobę na dyżurze. Nic jeszcze nie zostało wysłane.",
      sentAuthority: "Jest zgoda osoby na dyżurze. Zgłoszenie zostało wysłane do inspekcji pracy.",
      sentEmployer: "Jest zgoda osoby na dyżurze. Zgłoszenie zostało wysłane do pracodawcy.",
      sentSms: "Jest zgoda osoby na dyżurze. SMS jest w drodze.",
      rejected: "Osoba na dyżurze nie wyraziła zgody, więc nic nie zostało wysłane. Zgłoszenie jest u nas zapisane.",
      expired: "Nikt na dyżurze nie odpowiedział na czas, więc nic nie zostało wysłane. Zgłoszenie jest u nas zapisane.",
      cancelled: "Dobrze. Nic nie zostało wysłane.",
      failed: "Coś poszło nie tak i nic nie zostało wysłane. Zgłoszenie jest u nas zapisane.",
      callback: "W tej chwili nie da się połączyć, ale osoba na dyżurze już wie o prośbie o rozmowę. W razie niebezpieczeństwa proszę dzwonić pod 112.",
      silence: "Halo, czy mnie słychać?",
      silenceEnd: "Nic nie słychać, więc teraz zakończę rozmowę. W razie niebezpieczeństwa proszę dzwonić pod 112. Można zadzwonić ponownie o każdej porze.",
      stopped: "Rozmowa została zatrzymana przez człowieka. W razie niebezpieczeństwa proszę dzwonić pod 112.",
      timeUp: "To już limit czasu jednej rozmowy, więc teraz się rozłączę. W razie niebezpieczeństwa proszę dzwonić pod 112. Można zadzwonić ponownie w każdej chwili.",
      technical: "Przepraszamy, mamy problem techniczny. W razie niebezpieczeństwa proszę dzwonić pod 112. W innej sprawie proszę zadzwonić za kilka minut.",
      sayAgain: "Przepraszam, nie udało się tego usłyszeć. Proszę powtórzyć.",
      oneMoment: "Dobrze, chwileczkę.",
      anythingElse: "Czy mogę jeszcze w czymś pomóc?",
      goodbye: "Dziękuję za telefon. Wszystkiego dobrego, do widzenia.",
      askWhere: "Rozumiem. Gdzie to jest i jaka firma tam zatrudnia?",
      askCountry: "A w jakim to jest kraju?",
      correct: "Przepraszam. Co mam zmienić?",
      saved: "Dobrze, zapisane. Zgłoszenie może trafić do inspekcji pracy, do pracodawcy, albo mogę wysłać SMS z podsumowaniem. Może też zostać tylko u nas. Co wybieramy?",
      urgent: "Dobrze, osoba na dyżurze już to widzi. Zostaję na linii.",
      legal: "Nie udzielam porad prawnych, ale mogę połączyć z człowiekiem. Czy tak zrobić?",
      privacy: "Tylko osoba na dyżurze i odbiorca zgłoszenia.",
      more: "Dobrze. Co jeszcze się stało?",
      readBack: "Powtórzę, co mam zapisane: Od trzech tygodni nie dostaję wypłaty. To magazyn w Venlo, firma nazywa się Northfield Packing. W Holandii. Czy to się zgadza?",
      readBackBefore: "Powtórzę, co mam zapisane:",
      readBackAfter: "Czy to się zgadza?"
    },
    caller: {
      "caller-what": "Od trzech tygodni nie dostaję wypłaty.",
      "caller-where": "To magazyn w Venlo, firma nazywa się Northfield Packing.",
      "caller-country": "W Holandii.",
      "caller-yes": "Tak.",
      "caller-to": "Proszę wysłać to do inspekcji pracy.",
      "caller-sms": "Proszę też wysłać mi SMS.",
      "caller-no": "Nie, dziękuję."
    }
  },
  hu: {
    line: {
      greeting: "Jó napot, ez a Two Yes, telefonvonal külföldön dolgozóknak. Ön egy AI-asszisztenssel beszél.",
      menuDefault: "Magyarul: nyomja meg a négyes gombot, vagy mondja el, mi történt.",
      ready: "Rendben, magyarul beszélünk. Ön egy AI-asszisztenssel beszél.",
      whatHappened: "Mi történt?",
      goOn: "Hallgatom önt. Kérem, mondja.",
      emergency: "Ha bárki veszélyben van, tegye le, és azonnal hívja ezt a számot: 1 1 2. Ha nem tud telefonálni, maradjon vonalban, és mondja meg, hol van.",
      consequenceAuthority: "Előbb egy fontos dolog: ha a bejelentés elment a munkaügyi felügyeletnek, azt már senki nem tudja visszavonni.",
      consequenceEmployer: "Előbb egy fontos dolog: ha a bejelentés elment a munkáltatónak, azt már senki nem tudja visszavonni, és a munkáltató kitalálhatja, ki telefonált.",
      consequenceSms: "Előbb egy fontos dolog: ha az SMS megérkezett, bárki elolvashatja, aki meg tudja nyitni a telefont.",
      withName: "A neve benne lesz.",
      withoutName: "A neve nem lesz benne.",
      askConsent: "Ezt egy ügyeletes embernek is jóvá kell hagynia. Megkérdezzem? Igen vagy nem?",
      yesOrNo: "Akkor kérjem, hogy küldjék el? Mondja, hogy igen vagy nem. Gombbal is lehet: egyes az igen, kettes a nem.",
      waitingForPerson: "Köszönöm. Már kérdezem az ügyeletest. Kérem, maradjon vonalban.",
      stillWaiting: "Még várunk az ügyeletesre. Eddig semmi nem ment el.",
      sentAuthority: "Az ügyeletes jóváhagyta. A bejelentés elment a munkaügyi felügyeletnek.",
      sentEmployer: "Az ügyeletes jóváhagyta. A bejelentés elment a munkáltatónak.",
      sentSms: "Az ügyeletes jóváhagyta. Az SMS úton van.",
      rejected: "Az ügyeletes nem hagyta jóvá, ezért semmi nem ment el. A bejelentést elmentettük.",
      expired: "Az ügyeletes nem válaszolt időben, ezért semmi nem ment el. A bejelentést elmentettük.",
      cancelled: "Rendben. Semmi nem ment el.",
      failed: "Hiba történt, semmi nem ment el. A bejelentést elmentettük.",
      callback: "Most nem tudom kapcsolni, de az ügyeletes már tudja, hogy beszélni szeretne vele. Ha veszélyben van, hívja ezt a számot: 1 1 2.",
      silence: "Halló, itt van még?",
      silenceEnd: "Nem hallom, ezért most leteszem. Ha veszélyben van, hívja ezt a számot: 1 1 2. Bármikor visszahívhat.",
      stopped: "Ezt a hívást egy ember leállította. Ha veszélyben van, hívja ezt a számot: 1 1 2.",
      timeUp: "Elértük az egy hívásra szánt időt, ezért most leteszem. Ha veszélyben van, hívja ezt a számot: 1 1 2. Bármikor újra hívhat.",
      technical: "Elnézést, technikai hiba van. Ha veszélyben van, hívja ezt a számot: 1 1 2. Más ügyben kérem, hívjon újra néhány perc múlva.",
      sayAgain: "Elnézést, ezt nem értettem. Megismételné?",
      oneMoment: "Rendben, egy pillanat.",
      anythingElse: "Segíthetek még valamiben?",
      goodbye: "Köszönjük a hívást. Minden jót, viszonthallásra.",
      askWhere: "Értem. Hol történt ez, és melyik cégnél dolgozik?",
      askCountry: "És ez melyik országban van?",
      correct: "Elnézést. Mit javítsak ki?",
      saved: "Rendben, elmentettem. Elküldhetem a munkaügyi felügyeletnek, a munkáltatónak, vagy SMS-ben önnek egy összefoglalót. Az is lehet, hogy csak nálunk marad. Mi legyen?",
      urgent: "Rendben, az ügyeletes már látja. Vonalban maradok.",
      legal: "Jogi tanácsot nem adhatok, de kapcsolhatok egy embert. Szeretné?",
      privacy: "Csak az ügyeletes, és az, aki megkapja.",
      more: "Rendben. Mi történt még?",
      readBack: "Visszaolvasom, amit felírtam: Három hete nem kapok fizetést. Egy raktárban, Venlóban, a cég neve Northfield Packing. Hollandiában. Jól értettem?",
      readBackBefore: "Visszaolvasom, amit felírtam:",
      readBackAfter: "Jól értettem?"
    },
    caller: {
      "caller-what": "Három hete nem kapok fizetést.",
      "caller-where": "Egy raktárban, Venlóban, a cég neve Northfield Packing.",
      "caller-country": "Hollandiában.",
      "caller-yes": "Igen.",
      "caller-to": "Küldje el a munkaügyi felügyeletnek.",
      "caller-sms": "Kérek egy összefoglalót SMS-ben.",
      "caller-no": "Nem, köszönöm."
    }
  },
  nl: {
    line: {
      greeting: "Goedendag, u spreekt met de digitale AI-assistent van Two Yes, een lijn voor mensen die in het buitenland werken.",
      menuDefault: "Voor Nederlands, toets 5, of vertel meteen wat er is gebeurd.",
      ready: "Goed, we spreken Nederlands. U spreekt met de digitale AI-assistent van Two Yes.",
      whatHappened: "Wat is er gebeurd?",
      goOn: "Ik luister. Gaat u verder.",
      emergency: "Is er iemand in gevaar? Hang dan op en bel nu 1 1 2. Kunt u niet bellen, blijf dan aan de lijn en vertel waar u bent.",
      consequenceAuthority: "Eerst iets belangrijks: als uw melding bij de arbeidsinspectie is, kan niemand die nog terugnemen.",
      consequenceEmployer: "Eerst iets belangrijks: als uw melding bij uw werkgever is, kan niemand die nog terugnemen, en uw werkgever kan raden wie er belde.",
      consequenceSms: "Eerst iets belangrijks: als het sms-bericht op uw telefoon staat, kan iedereen die uw telefoon kan openen het lezen.",
      withName: "Uw naam staat erin.",
      withoutName: "Uw naam staat er niet in.",
      askConsent: "Een medewerker moet het ook goedkeuren. Zal ik het vragen? Ja of nee?",
      yesOrNo: "Zal ik dus vragen om het te versturen? Ja of nee?",
      waitingForPerson: "Dank u. Ik heb het aan de medewerker gevraagd. Blijf alstublieft aan de lijn.",
      stillWaiting: "Ik wacht nog op de medewerker. Er is nog niets verstuurd.",
      sentAuthority: "De medewerker heeft het goedgekeurd. Uw melding is naar de arbeidsinspectie gestuurd.",
      sentEmployer: "De medewerker heeft het goedgekeurd. Uw melding is naar uw werkgever gestuurd.",
      sentSms: "De medewerker heeft het goedgekeurd. Het sms-bericht is onderweg.",
      rejected: "De medewerker heeft het niet goedgekeurd, dus er is niets verstuurd. Uw melding blijft hier bewaard.",
      expired: "De medewerker heeft niet op tijd geantwoord, dus er is niets verstuurd. Uw melding blijft hier bewaard.",
      cancelled: "Goed. Er is niets verstuurd.",
      failed: "Er ging iets mis en er is niets verstuurd. Uw melding blijft hier bewaard.",
      callback: "Ik kan u nu niet doorverbinden, maar de medewerker weet dat u iemand wilt spreken. Bent u in gevaar, bel dan 1 1 2.",
      silence: "Bent u er nog?",
      silenceEnd: "Ik hoor u niet, dus ik hang nu op. Bent u in gevaar, bel dan 1 1 2. U kunt altijd terugbellen.",
      stopped: "Een medewerker heeft dit gesprek gestopt. Bent u in gevaar, bel dan 1 1 2.",
      timeUp: "We hebben de maximale tijd voor één gesprek bereikt, dus ik hang nu op. Bent u in gevaar, bel dan 1 1 2. U kunt altijd terugbellen.",
      technical: "Sorry, we hebben een technisch probleem. Bent u in gevaar, bel dan 1 1 2. Bel anders over een paar minuten opnieuw.",
      sayAgain: "Sorry, dat heb ik niet verstaan. Kunt u het herhalen?",
      oneMoment: "Goed, een moment.",
      anythingElse: "Kan ik nog iets voor u doen?",
      goodbye: "Bedankt voor uw telefoontje. Het beste, en tot ziens.",
      askWhere: "Goed. Waar is dat, en voor welk bedrijf werkt u?",
      askCountry: "En in welk land is dat?",
      correct: "Sorry. Wat moet ik veranderen?",
      saved: "Goed, dat is opgeslagen. Ik kan het naar de arbeidsinspectie sturen, naar uw werkgever, of u een samenvatting per sms sturen. Het kan ook alleen hier blijven. Wat wilt u?",
      urgent: "Goed, de medewerker ziet het al. Ik blijf aan de lijn.",
      legal: "Ik mag geen juridisch advies geven, maar ik kan u doorverbinden. Wilt u dat?",
      privacy: "Alleen de medewerker en degene die het ontvangt.",
      more: "Goed. Wat is er nog meer gebeurd?",
      readBack: "Ik herhaal wat ik heb opgeschreven: Ik heb al drie weken geen loon gekregen. In een magazijn in Venlo, het bedrijf heet Northfield Packing. In Nederland. Klopt dat?",
      readBackBefore: "Ik herhaal wat ik heb opgeschreven:",
      readBackAfter: "Klopt dat?"
    },
    caller: {
      "caller-what": "Ik heb al drie weken geen loon gekregen.",
      "caller-where": "In een magazijn in Venlo, het bedrijf heet Northfield Packing.",
      "caller-country": "In Nederland.",
      "caller-yes": "Ja.",
      "caller-to": "Stuur het naar de arbeidsinspectie.",
      "caller-sms": "Stuur mij een samenvatting per sms.",
      "caller-no": "Nee, dank u."
    }
  }
};

/** Takes an answer apart into recorded sentences. A visitor's own words have no file. */
export function pieces(text, language, who) {
  const known = Object.entries(RECORDED[language][who])
    .map(([name, sentence]) => ({ text: sentence, file: `./voice/${language}/${name}.m4a` }))
    .sort((a, b) => b.text.length - a.text.length);
  const found = [];
  let rest = text.replace(/\s+/g, " ").trim();
  while (rest) {
    const next = known
      .map((piece) => ({ ...piece, at: rest.indexOf(piece.text) }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => a.at - b.at || b.text.length - a.text.length)[0];
    const own = (next ? rest.slice(0, next.at) : rest).trim();
    if (own) found.push({ text: own });
    if (!next) break;
    found.push({ text: next.text, file: next.file });
    rest = rest.slice(next.at + next.text.length).trim();
  }
  return found;
}
