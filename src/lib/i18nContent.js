export function localisedName(component, language) {
    if (language.startsWith('ar'))
        return component.nameAr?.trim() || component.name;
    return component.name;
}
